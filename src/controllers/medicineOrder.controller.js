import mongoose from "mongoose";
import Medicine from "../models/Medicine.js";
import MedicineOrder, { ORDER_STATUS } from "../models/MedicineOrder.js";
import User from "../models/User.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import ApiError from "../utils/ApiError.js";
import {
  createAmountOrder,
  ensureCaptured,
  paymentMode,
  refundGenericPayment,
  toPaise,
  verifyRazorpaySignature,
} from "../services/payment.service.js";
import { sendMedicineOrderEmail } from "../config/mailer.js";

const FREE_DELIVERY_THRESHOLD = 499;
const STANDARD_DELIVERY_FEE = 49;

const makeOrderNumber = () =>
  `MED-${Date.now().toString(36).toUpperCase().slice(-5)}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;

const loadOwnOrder = async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(404, "Order not found");
  const o = await MedicineOrder.findById(req.params.id).populate("patient", "firstName lastName email");
  if (!o || (String(o.patient?._id || o.patient) !== String(req.user._id) && req.user.role !== "admin")) {
    throw new ApiError(404, "Order not found");
  }
  return o;
};

const validateAddress = (addr = {}) => {
  const fullName = String(addr.fullName || "").trim();
  const phone = String(addr.phone || "").trim();
  const line1 = String(addr.line1 || "").trim();
  const line2 = String(addr.line2 || "").trim();
  const city = String(addr.city || "").trim();
  const state = String(addr.state || "").trim();
  const pincode = String(addr.pincode || "").trim();
  if (!fullName || !phone || !line1 || !city || !state || !/^\d{5,6}$/.test(pincode)) {
    throw new ApiError(400, "Enter a complete delivery address with a valid 6-digit PIN code.");
  }
  return { fullName, phone, line1, line2, city, state, pincode };
};

export const createMedicineOrder = asyncHandler(async (req, res) => {
  const rawItems = req.body?.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ApiError(400, "Your cart is empty.");
  }
  const shippingAddress = validateAddress(req.body?.shippingAddress);
  const prescriptionNote = String(req.body?.prescriptionNote || "").trim().slice(0, 500);

  const merged = new Map();
  for (const row of rawItems) {
    const id = String(row?.medicineId || "");
    const qty = Math.floor(Number(row?.quantity || 0));
    if (!mongoose.isValidObjectId(id) || qty < 1 || qty > 20) {
      throw new ApiError(400, "Invalid medicine or quantity (1–20 per item).");
    }
    merged.set(id, (merged.get(id) || 0) + qty);
  }

  const meds = await Medicine.find({ _id: { $in: [...merged.keys()] }, isActive: true });
  const medMap = new Map(meds.map((m) => [String(m._id), m]));

  const items = [];
  let itemsTotal = 0;
  for (const [id, quantity] of merged.entries()) {
    const med = medMap.get(id);
    if (!med) throw new ApiError(404, "One of the selected medicines is no longer available.");
    if (med.stock < quantity) {
      throw new ApiError(409, `Only ${med.stock} pack(s) of ${med.name} left in stock.`);
    }
    const unitPrice = Number(med.discountPrice ?? med.price);
    const subtotal = Math.round(unitPrice * quantity * 100) / 100;
    itemsTotal += subtotal;
    items.push({
      medicine: med._id,
      name: med.name,
      brand: med.brand,
      packSize: med.packSize,
      dosageForm: med.dosageForm,
      unitPrice,
      quantity,
      subtotal,
      requiresPrescription: Boolean(med.requiresPrescription),
    });
  }

  const hasRx = items.some((i) => i.requiresPrescription);
  if (hasRx && !prescriptionNote) {
    throw new ApiError(400, "Please enter your prescribing doctor's name or prescription reference for Rx items.");
  }

  itemsTotal = Math.round(itemsTotal * 100) / 100;
  const deliveryFee = itemsTotal >= FREE_DELIVERY_THRESHOLD ? 0 : STANDARD_DELIVERY_FEE;
  const totalAmount = Math.round((itemsTotal + deliveryFee) * 100) / 100;

  const order = await MedicineOrder.create({
    patient: req.user._id,
    orderNumber: makeOrderNumber(),
    items,
    itemsTotal,
    deliveryFee,
    totalAmount,
    shippingAddress,
    prescriptionNote,
    status: ORDER_STATUS.PENDING_PAYMENT,
    paymentStatus: "unpaid",
  });

  res.status(201).json({ success: true, message: "Order created", data: order });
});

export const createOrderPayment = asyncHandler(async (req, res) => {
  const o = await loadOwnOrder(req);
  if (String(o.patient?._id || o.patient) !== String(req.user._id)) {
    throw new ApiError(403, "Only the buyer can pay for this order.");
  }
  if (o.paymentStatus === "paid") throw new ApiError(409, "This order is already paid.");
  if (o.status === ORDER_STATUS.CANCELLED) throw new ApiError(410, "This order was cancelled.");

  const order = await createAmountOrder({
    amountRupees: o.totalAmount,
    receipt: o.orderNumber,
    notes: { medicineOrderId: String(o._id), orderNumber: o.orderNumber },
  });
  o.payment.provider = order.mode;
  o.payment.orderId = order.orderId;
  await o.save();
  res.json({ success: true, data: order });
});

const deductStockForOrder = async (items) => {
  const deducted = [];
  for (const item of items) {
    const updated = await Medicine.findOneAndUpdate(
      { _id: item.medicine, stock: { $gte: item.quantity }, isActive: true },
      { $inc: { stock: -item.quantity } },
      { new: true },
    );
    if (!updated) {
      for (const prev of deducted) {
        await Medicine.updateOne({ _id: prev.medicine }, { $inc: { stock: prev.quantity } });
      }
      throw new ApiError(409, `${item.name} went out of stock before payment completed.`);
    }
    deducted.push(item);
  }
};

export const settleMedicineOrder = async (o, provider, paymentId) => {
  if (o.paymentStatus === "paid") return o;
  await deductStockForOrder(o.items);
  const updated = await MedicineOrder.findOneAndUpdate(
    { _id: o._id, paymentStatus: "unpaid" },
    {
      $set: {
        status: ORDER_STATUS.CONFIRMED,
        paymentStatus: "paid",
        "payment.provider": provider,
        "payment.paymentId": paymentId,
        "payment.paidAt": new Date(),
      },
    },
    { new: true },
  );
  if (updated) {
    const user = await User.findById(updated.patient);
    if (user) {
      sendMedicineOrderEmail({
        to: user.email,
        name: user.firstName,
        order: updated,
        event: "confirmed",
      });
    }
  }
  return updated || MedicineOrder.findById(o._id);
};

export const verifyOrderPayment = asyncHandler(async (req, res) => {
  const o = await loadOwnOrder(req);
  if (String(o.patient?._id || o.patient) !== String(req.user._id)) {
    throw new ApiError(403, "Only the buyer can pay for this order.");
  }
  if (o.paymentStatus === "paid") {
    return res.json({ success: true, message: "Already paid", data: o });
  }
  if (o.status === ORDER_STATUS.CANCELLED) {
    throw new ApiError(410, "This order was cancelled.");
  }

  if (paymentMode() === "demo") {
    if (o.payment?.provider !== "demo" || !o.payment.orderId) {
      throw new ApiError(400, "Start the payment first.");
    }
    if (req.body?.outcome === "fail") {
      throw new ApiError(402, "The demo payment was declined. Try again.");
    }
    const settled = await settleMedicineOrder(o, "demo", `demo_med_${Date.now().toString(36)}`);
    return res.json({ success: true, message: "Payment received. Order confirmed.", data: settled });
  }

  const {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature,
  } = req.body || {};
  if (orderId !== o.payment?.orderId || !verifyRazorpaySignature({ orderId, paymentId, signature })) {
    throw new ApiError(400, "Payment could not be verified.");
  }
  await ensureCaptured(paymentId, toPaise(o.totalAmount));
  try {
    const settled = await settleMedicineOrder(o, "razorpay", paymentId);
    return res.json({ success: true, message: "Payment received. Order confirmed.", data: settled });
  } catch (err) {
    if (err.status === 409) {
      const refundId = await refundGenericPayment({
        payment: { provider: "razorpay", paymentId },
        id: o._id,
        rupees: o.totalAmount,
        notes: { medicineOrderId: String(o._id), reason: "Item out of stock" },
      }).catch(() => null);
      o.status = ORDER_STATUS.CANCELLED;
      o.paymentStatus = refundId ? "refunded" : "paid";
      o.payment.provider = "razorpay";
      o.payment.paymentId = paymentId;
      o.payment.refundId = refundId;
      o.payment.refundedAt = refundId ? new Date() : undefined;
      o.cancelReason = "Out of stock during payment";
      o.cancelledAt = new Date();
      await o.save();
    }
    throw err;
  }
});

export const myMedicineOrders = asyncHandler(async (req, res) => {
  const list = await MedicineOrder.find({ patient: req.user._id }).sort({ createdAt: -1 }).limit(100);
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: list });
});

export const getMedicineOrder = asyncHandler(async (req, res) => {
  const o = await loadOwnOrder(req);
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: o });
});

const cancelOrderCore = async (o, { byAdmin = false, reason = "" } = {}) => {
  if (![ORDER_STATUS.PENDING_PAYMENT, ORDER_STATUS.CONFIRMED, ORDER_STATUS.PACKED].includes(o.status)) {
    throw new ApiError(409, "Orders that are already shipped or delivered cannot be cancelled.");
  }
  const wasPaid = o.paymentStatus === "paid";
  if (wasPaid) {
    o.payment.refundId = await refundGenericPayment({
      payment: o.payment,
      id: o._id,
      rupees: o.totalAmount,
      notes: { medicineOrderId: String(o._id), reason: "Medicine order cancelled" },
    });
    o.payment.refundedAt = new Date();
    o.paymentStatus = "refunded";
    for (const item of o.items) {
      await Medicine.updateOne({ _id: item.medicine }, { $inc: { stock: item.quantity } });
    }
  }
  o.status = ORDER_STATUS.CANCELLED;
  o.cancelledAt = new Date();
  o.cancelReason = reason || (byAdmin ? "Cancelled by pharmacy" : "Cancelled by customer");
  await o.save();

  if (wasPaid) {
    const user = await User.findById(o.patient?._id || o.patient);
    if (user) {
      sendMedicineOrderEmail({
        to: user.email,
        name: user.firstName,
        order: o,
        event: "cancelled",
      });
    }
  }
  return o;
};

export const cancelMedicineOrder = asyncHandler(async (req, res) => {
  const o = await loadOwnOrder(req);
  const byAdmin = req.user.role === "admin" && String(o.patient?._id || o.patient) !== String(req.user._id);
  const updated = await cancelOrderCore(o, {
    byAdmin,
    reason: String(req.body?.reason || "").slice(0, 200),
  });
  res.json({
    success: true,
    message: updated.paymentStatus === "refunded"
      ? `Order cancelled. ₹${updated.totalAmount} will be refunded.`
      : "Order cancelled.",
    data: updated,
  });
});

// ---------- admin ----------
export const adminListOrders = asyncHandler(async (req, res) => {
  const { status } = req.query;
  const filter = {};
  if (typeof status === "string" && status) filter.status = status;
  const list = await MedicineOrder.find(filter)
    .populate("patient", "firstName lastName email")
    .sort({ createdAt: -1 })
    .limit(300);
  res.json({ success: true, data: list });
});

export const adminUpdateOrderStatus = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(404, "Order not found");
  const o = await MedicineOrder.findById(req.params.id);
  if (!o) throw new ApiError(404, "Order not found");
  const next = req.body?.status;
  if (next === ORDER_STATUS.CANCELLED) {
    await cancelOrderCore(o, {
      byAdmin: true,
      reason: String(req.body?.reason || "").slice(0, 200),
    });
  } else if ([ORDER_STATUS.PACKED, ORDER_STATUS.SHIPPED, ORDER_STATUS.DELIVERED].includes(next)) {
    if (o.paymentStatus !== "paid") {
      throw new ApiError(409, "Only paid orders can move through fulfillment.");
    }
    o.status = next;
    await o.save();
  } else {
    throw new ApiError(400, "Invalid order status transition.");
  }
  const populated = await MedicineOrder.findById(o._id).populate("patient", "firstName lastName email");
  res.json({ success: true, message: "Order updated", data: populated });
});
