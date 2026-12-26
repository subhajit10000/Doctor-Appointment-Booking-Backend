import mongoose from "mongoose";
import Appointment from "../models/Appointment.js";
import Doctor from "../models/Doctor.js";
import Medicine from "../models/Medicine.js";
import MedicineOrder from "../models/MedicineOrder.js";
import User from "../models/User.js";
import { settleMedicineOrder } from "./medicineOrder.controller.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import ApiError from "../utils/ApiError.js";
import env from "../config/env.js";
import { isValidDateStr, slotInstant } from "../utils/clinicTime.js";
import {
  generateDaySlots,
  isWithinBookingWindow,
  releaseExpiredHolds,
} from "../services/slot.service.js";
import {
  createPaymentOrder,
  paymentMode,
  verifyRazorpaySignature,
  verifyWebhookSignature,
  ensureCaptured,
  refundPayment,
  cancellationBreakdown,
  toPaise,
  razorpayKeyKind,
} from "../services/payment.service.js";
import logger from "../utils/logger.js";
import { sendAppointmentEmail } from "../config/mailer.js";

const DOCTOR_FIELDS =
  "name specialization qualification photo clinic city fee slotMinutes";
const PATIENT_FIELDS = "firstName lastName email";
const populate = (q) =>
  q.populate("doctor", DOCTOR_FIELDS).populate("patient", PATIENT_FIELDS);

const loadOwn = async (req) => {
  if (!mongoose.isValidObjectId(req.params.id))
    throw new ApiError(404, "Appointment not found");
  const a = await Appointment.findById(req.params.id);
  if (
    !a ||
    (String(a.patient) !== String(req.user._id) && req.user.role !== "admin")
  )
    throw new ApiError(404, "Appointment not found");
  return a;
};

const send = async (res, id, status = 200, message) => {
  const data = await populate(Appointment.findById(id));
  res.status(status).json({ success: true, message, data });
};

export const config = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: {
      paymentMode: paymentMode(),
      keyKind: paymentMode() === "razorpay" ? razorpayKeyKind() : null,
      holdMinutes: env.SLOT_HOLD_MINUTES,
      bookingWindowDays: env.BOOKING_WINDOW_DAYS,
      cancelCutoffHours: env.CANCEL_CUTOFF_HOURS,
      cancellationFeePercent: env.CANCELLATION_FEE_PERCENT,
    },
  });
});

// Step 1: hold a slot for a few minutes while the patient pays.
export const createAppointment = asyncHandler(async (req, res) => {
  const { doctorId, date, startTime } = req.body || {};
  const reason = String(req.body?.reason || "")
    .trim()
    .slice(0, 500);
  if (!mongoose.isValidObjectId(doctorId))
    throw new ApiError(400, "Choose a doctor.");
  if (!isValidDateStr(String(date)))
    throw new ApiError(400, "Choose a valid date.");
  if (!isWithinBookingWindow(date))
    throw new ApiError(
      400,
      `You can book from today up to ${env.BOOKING_WINDOW_DAYS} days ahead.`,
    );
  const doctor = await Doctor.findById(doctorId);
  if (!doctor || !doctor.isActive) throw new ApiError(404, "Doctor not found");
  const slot = generateDaySlots(doctor, date).find(
    (s) => s.startTime === startTime,
  );
  if (!slot)
    throw new ApiError(400, "That time is not in the doctor's schedule.");
  const startsAt = slotInstant(date, slot.startTime);
  if (startsAt.getTime() <= Date.now())
    throw new ApiError(400, "That time has already passed.");

  await releaseExpiredHolds({ doctor: doctor._id, date });

  // The patient is retrying the same slot: resume their hold.
  const mine = await Appointment.findOne({
    patient: req.user._id,
    doctor: doctor._id,
    date,
    startTime: slot.startTime,
    status: "pending",
    slotActive: true,
  });
  if (mine) {
    mine.holdExpiresAt = new Date(Date.now() + env.SLOT_HOLD_MINUTES * 60000);
    mine.reason = reason || mine.reason;
    await mine.save();
    return send(res, mine._id, 200, "Slot held");
  }

  await releaseExpiredHolds({ patient: req.user._id });
  const openHolds = await Appointment.countDocuments({
    patient: req.user._id,
    status: "pending",
    slotActive: true,
  });
  if (openHolds >= 3)
    throw new ApiError(
      429,
      "You have several unpaid bookings. Pay for or cancel them first.",
    );

  // Friendly early rejection; the unique index below still guards against two simultaneous requests.
  if (
    await Appointment.exists({
      doctor: doctor._id,
      date,
      startTime: slot.startTime,
      slotActive: true,
    })
  ) {
    throw new ApiError(
      409,
      "That slot was just booked. Please pick another time.",
    );
  }
  try {
    const a = await Appointment.create({
      patient: req.user._id,
      doctor: doctor._id,
      date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      startsAt,
      reason,
      fee: doctor.fee,
      status: "pending",
      slotActive: true,
      holdExpiresAt: new Date(Date.now() + env.SLOT_HOLD_MINUTES * 60000),
    });
    return send(res, a._id, 201, "Slot held");
  } catch (e) {
    if (e.code === 11000)
      throw new ApiError(
        409,
        "Someone just booked that slot. Please pick another time.",
      );
    throw e;
  }
});

const assertHoldable = async (a) => {
  if (a.status === "confirmed")
    throw new ApiError(409, "This appointment is already paid.");
  if (a.status !== "pending")
    throw new ApiError(
      410,
      "This booking is no longer active. Please choose a slot again.",
    );
  if (a.holdExpiresAt && a.holdExpiresAt.getTime() <= Date.now()) {
    a.status = "expired";
    a.slotActive = false;
    await a.save();
    throw new ApiError(
      410,
      "Your slot hold expired. Please choose a slot again.",
    );
  }
};

// Step 2: start a payment.
export const createOrder = asyncHandler(async (req, res) => {
  const a = await loadOwn(req);
  if (String(a.patient) !== String(req.user._id))
    throw new ApiError(403, "Only the patient can pay for this appointment.");
  await assertHoldable(a);
  if (a.fee <= 0)
    throw new ApiError(400, "This appointment has no fee. Confirm it instead.");
  const order = await createPaymentOrder(a);
  a.payment.provider = order.mode;
  a.payment.orderId = order.orderId;
  await a.save();
  res.json({ success: true, data: order });
});

const confirm = async (a, provider, paymentId) => {
  const updated = await Appointment.findOneAndUpdate(
    { _id: a._id, status: "pending" },
    {
      $set: {
        status: "confirmed",
        paymentStatus: "paid",
        holdExpiresAt: null,
        "payment.provider": provider,
        "payment.paymentId": paymentId,
        "payment.paidAt": new Date(),
      },
    },
    { new: true },
  );
  if (!updated) return null;
  const [patient, doctor] = await Promise.all([
    User.findById(updated.patient),
    Doctor.findById(updated.doctor),
  ]);
  if (patient && doctor)
    sendAppointmentEmail({
      to: patient.email,
      name: patient.firstName,
      doctor,
      appointment: updated,
      event: "confirmed",
    });
  return updated;
};

// Step 3: confirm the payment and lock the booking in.
export const verifyPayment = asyncHandler(async (req, res) => {
  const a = await loadOwn(req);
  if (String(a.patient) !== String(req.user._id))
    throw new ApiError(403, "Only the patient can pay for this appointment.");
  if (a.status === "confirmed")
    return send(res, a._id, 200, "Already confirmed");

  if (paymentMode() === "demo") {
    await assertHoldable(a);
    if (a.payment?.provider !== "demo" || !a.payment.orderId)
      throw new ApiError(400, "Start the payment first.");
    if (req.body?.outcome === "fail")
      throw new ApiError(402, "The demo payment was declined. Try again.");
    const ok = await confirm(a, "demo", `demo_pay_${Date.now().toString(36)}`);
    if (!ok) throw new ApiError(409, "This booking changed. Please refresh.");
    return send(res, a._id, 200, "Payment received. Appointment confirmed.");
  }

  const {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature,
  } = req.body || {};
  if (
    orderId !== a.payment?.orderId ||
    !verifyRazorpaySignature({ orderId, paymentId, signature })
  ) {
    throw new ApiError(400, "Payment could not be verified.");
  }
  await settleRazorpayPayment(a, paymentId);
  return send(res, a._id, 200, "Payment received. Appointment confirmed.");
});

// Money has reached Razorpay for this appointment: capture it, then confirm the booking.
// Shared by the browser callback and the webhook, so whichever arrives first wins and the other is a no-op.
export const settleRazorpayPayment = async (a, paymentId) => {
  const fresh = await Appointment.findById(a._id);
  if (fresh.status === "confirmed" || fresh.status === "completed")
    return fresh;
  await ensureCaptured(paymentId, toPaise(fresh.fee));
  // If the hold lapsed while paying, try to take the slot back; otherwise refund in full.
  if (fresh.status === "expired") {
    try {
      fresh.status = "pending";
      fresh.slotActive = true;
      await fresh.save();
    } catch {
      const refundId = await refundPayment(
        {
          ...fresh.toObject(),
          payment: { ...fresh.payment, provider: "razorpay", paymentId },
        },
        fresh.fee,
      ).catch(() => null);
      await Appointment.updateOne(
        { _id: fresh._id },
        {
          $set: {
            paymentStatus: refundId ? "refunded" : "paid",
            refundAmount: refundId ? fresh.fee : 0,
            "payment.provider": "razorpay",
            "payment.paymentId": paymentId,
            "payment.refundId": refundId,
            "payment.refundedAt": refundId ? new Date() : undefined,
          },
        },
      );
      throw new ApiError(
        409,
        "Your slot was taken while paying. Your payment is being refunded.",
      );
    }
  }
  if (fresh.status !== "pending")
    throw new ApiError(409, "This booking is no longer active.");
  const ok = await confirm(fresh, "razorpay", paymentId);
  if (!ok) return Appointment.findById(a._id);
  return ok;
};

// Razorpay -> server callback. Covers patients who pay and then close the tab before our page can confirm.
export const razorpayWebhook = async (req, res) => {
  try {
    if (
      !verifyWebhookSignature(req.rawBody, req.headers["x-razorpay-signature"])
    )
      return res
        .status(400)
        .json({ success: false, message: "Invalid signature" });
    const event = req.body?.event;
    const pay = req.body?.payload?.payment?.entity;
    if (
      ["payment.captured", "order.paid", "payment.authorized"].includes(
        event,
      ) &&
      pay?.order_id
    ) {
      const a = await Appointment.findOne({ "payment.orderId": pay.order_id });
      if (a) {
        await settleRazorpayPayment(a, pay.id).catch((e) =>
          logger.error(`Webhook settle failed for ${a._id}: ${e.message}`),
        );
      } else {
        const medOrder = await MedicineOrder.findOne({ "payment.orderId": pay.order_id });
        if (medOrder && medOrder.paymentStatus !== "paid") {
          await ensureCaptured(pay.id, toPaise(medOrder.totalAmount))
            .then(() => settleMedicineOrder(medOrder, "razorpay", pay.id))
            .catch((e) =>
              logger.error(`Webhook medicine settle failed for ${medOrder._id}: ${e.message}`),
            );
        }
      }
    }
    return res.json({ success: true });
  } catch (e) {
    logger.error(`Webhook error: ${e.message}`);
    return res.status(500).json({ success: false });
  }
};

export const myAppointments = asyncHandler(async (req, res) => {
  await releaseExpiredHolds({ patient: req.user._id });
  const list = await populate(
    Appointment.find({ patient: req.user._id, status: { $ne: "expired" } })
      .sort({ startsAt: -1 })
      .limit(200),
  );
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: list });
});

export const getAppointment = asyncHandler(async (req, res) => {
  const a = await loadOwn(req);
  if (
    a.status === "pending" &&
    a.holdExpiresAt &&
    a.holdExpiresAt.getTime() <= Date.now()
  ) {
    a.status = "expired";
    a.slotActive = false;
    await a.save();
  }
  res.set("Cache-Control", "no-store");
  await send(res, a._id);
});

const assertCancellable = (a, byAdmin) => {
  if (!["pending", "confirmed"].includes(a.status))
    throw new ApiError(409, "This appointment can't be cancelled.");
  if (a.status === "confirmed" && !byAdmin) {
    const cutoff = a.startsAt.getTime() - env.CANCEL_CUTOFF_HOURS * 3600000;
    if (Date.now() > cutoff)
      throw new ApiError(
        400,
        `Appointments can be cancelled up to ${env.CANCEL_CUTOFF_HOURS} hours before the start time.`,
      );
  }
};

const cancelAppointment = async (a, { byAdmin, reason }) => {
  assertCancellable(a, byAdmin);
  const { fee, refund } = cancellationBreakdown(a, { byAdmin });
  if (a.paymentStatus === "paid") {
    if (refund > 0) {
      a.payment.refundId = await refundPayment(a, refund);
      a.payment.refundedAt = new Date();
    }
    a.refundAmount = refund;
    a.cancellationFee = fee;
    a.paymentStatus =
      refund === 0 ? "paid" : fee > 0 ? "partially_refunded" : "refunded";
  }
  a.status = "cancelled";
  a.slotActive = false;
  a.cancelledAt = new Date();
  a.holdExpiresAt = null;
  a.cancelReason =
    reason || (byAdmin ? "Cancelled by clinic" : "Cancelled by patient");
  await a.save();
  const [patient, doctor] = await Promise.all([
    User.findById(a.patient),
    Doctor.findById(a.doctor),
  ]);
  if (patient && doctor && a.payment?.paidAt)
    sendAppointmentEmail({
      to: patient.email,
      name: patient.firstName,
      doctor,
      appointment: a,
      event: "cancelled",
      byAdmin,
    });
};

// What cancelling would cost, so the UI can show it before the patient commits.
export const cancelPreview = asyncHandler(async (req, res) => {
  const a = await loadOwn(req);
  const byAdmin =
    req.user.role === "admin" && String(a.patient) !== String(req.user._id);
  assertCancellable(a, byAdmin);
  const { fee, refund, percent } = cancellationBreakdown(a, { byAdmin });
  res.json({
    success: true,
    data: {
      paid: a.paymentStatus === "paid" ? a.fee : 0,
      cancellationFee: fee,
      refund,
      percent,
    },
  });
});

export const cancel = asyncHandler(async (req, res) => {
  const a = await loadOwn(req);
  await cancelAppointment(a, {
    byAdmin:
      req.user.role === "admin" && String(a.patient) !== String(req.user._id),
    reason: String(req.body?.reason || "").slice(0, 200),
  });
  const msg =
    a.refundAmount > 0
      ? `Appointment cancelled. ₹${a.refundAmount} will be refunded to your original payment method.`
      : "Appointment cancelled.";
  await send(res, a._id, 200, msg);
});

// ---------- admin ----------
export const adminList = asyncHandler(async (req, res) => {
  await releaseExpiredHolds();
  const { status, date, doctor } = req.query;
  const filter = { status: { $ne: "expired" } };
  if (typeof status === "string" && status) filter.status = status;
  if (typeof date === "string" && isValidDateStr(date)) filter.date = date;
  if (typeof doctor === "string" && mongoose.isValidObjectId(doctor))
    filter.doctor = doctor;
  const list = await populate(
    Appointment.find(filter).sort({ startsAt: -1 }).limit(500),
  );
  res.json({ success: true, data: list });
});

export const adminSetStatus = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id))
    throw new ApiError(404, "Appointment not found");
  const a = await Appointment.findById(req.params.id);
  if (!a) throw new ApiError(404, "Appointment not found");
  const next = req.body?.status;
  if (next === "cancelled") {
    await cancelAppointment(a, {
      byAdmin: true,
      reason: String(req.body?.reason || "").slice(0, 200),
    });
  } else if (next === "completed") {
    if (a.status !== "confirmed")
      throw new ApiError(
        409,
        "Only confirmed appointments can be marked completed.",
      );
    a.status = "completed";
    a.slotActive = false;
    await a.save();
  } else {
    throw new ApiError(400, "Status must be completed or cancelled.");
  }
  await send(res, a._id, 200, "Appointment updated");
});

export const adminStats = asyncHandler(async (req, res) => {
  await releaseExpiredHolds();
  const PAID = {
    paymentStatus: { $in: ["paid", "partially_refunded", "refunded"] },
  };
  const [doctors, patients, byStatus, collected, refunded, upcoming, medicinesCount, medRevenueAgg, medPendingOrders] =
    await Promise.all([
      Doctor.countDocuments({ isActive: true }),
      User.countDocuments({ role: "user" }),
      Appointment.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]),
      Appointment.aggregate([
        { $match: PAID },
        { $group: { _id: null, total: { $sum: "$fee" } } },
      ]),
      Appointment.aggregate([
        { $match: PAID },
        { $group: { _id: null, total: { $sum: "$refundAmount" } } },
      ]),
      Appointment.countDocuments({
        status: "confirmed",
        startsAt: { $gt: new Date() },
      }),
      Medicine.countDocuments({ isActive: true }),
      MedicineOrder.aggregate([
        { $match: { paymentStatus: "paid" } },
        { $group: { _id: null, total: { $sum: "$totalAmount" }, count: { $sum: 1 } } },
      ]),
      MedicineOrder.countDocuments({
        status: { $in: ["confirmed", "packed", "shipped"] },
      }),
    ]);
  const counts = Object.fromEntries(byStatus.map((s) => [s._id, s.n]));
  const appointmentRevenue =
    Math.round(((collected[0]?.total || 0) - (refunded[0]?.total || 0)) * 100) / 100;
  const pharmacyRevenue = Math.round((medRevenueAgg[0]?.total || 0) * 100) / 100;
  res.json({
    success: true,
    data: {
      doctors,
      patients,
      upcoming,
      revenue: appointmentRevenue,
      pharmacyRevenue,
      totalRevenue: Math.round((appointmentRevenue + pharmacyRevenue) * 100) / 100,
      medicinesCount,
      pharmacyOrders: medRevenueAgg[0]?.count || 0,
      activeDeliveries: medPendingOrders,
      counts,
    },
  });
});
