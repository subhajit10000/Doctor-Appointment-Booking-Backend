import mongoose from "mongoose";

export const ORDER_STATUS = {
  PENDING_PAYMENT: "pending_payment",
  CONFIRMED: "confirmed",
  PACKED: "packed",
  SHIPPED: "shipped",
  DELIVERED: "delivered",
  CANCELLED: "cancelled",
};

const orderItemSchema = new mongoose.Schema(
  {
    medicine: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Medicine",
      required: true,
    },
    name: { type: String, required: true },
    brand: { type: String, default: "" },
    packSize: { type: String, default: "" },
    dosageForm: { type: String, default: "Tablet" },
    unitPrice: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    subtotal: { type: Number, required: true, min: 0 },
    requiresPrescription: { type: Boolean, default: false },
  },
  { _id: false },
);

const medicineOrderSchema = new mongoose.Schema(
  {
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    orderNumber: {
      type: String,
      required: true,
      unique: true,
    },
    items: {
      type: [orderItemSchema],
      validate: [(v) => Array.isArray(v) && v.length > 0, "Order must have at least one item."],
    },
    itemsTotal: {
      type: Number,
      required: true,
      min: 0,
    },
    deliveryFee: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    shippingAddress: {
      fullName: { type: String, required: true, trim: true, maxlength: 80 },
      phone: { type: String, required: true, trim: true, maxlength: 20 },
      line1: { type: String, required: true, trim: true, maxlength: 160 },
      line2: { type: String, trim: true, maxlength: 160, default: "" },
      city: { type: String, required: true, trim: true, maxlength: 60 },
      state: { type: String, required: true, trim: true, maxlength: 60 },
      pincode: { type: String, required: true, trim: true, maxlength: 12 },
    },
    prescriptionNote: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    status: {
      type: String,
      enum: Object.values(ORDER_STATUS),
      default: ORDER_STATUS.PENDING_PAYMENT,
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ["unpaid", "paid", "refunded"],
      default: "unpaid",
    },
    payment: {
      provider: {
        type: String,
        enum: ["razorpay", "demo", null],
        default: null,
      },
      orderId: { type: String, default: null },
      paymentId: { type: String, default: null },
      refundId: { type: String, default: null },
      paidAt: Date,
      refundedAt: Date,
    },
    estimatedDelivery: {
      type: Date,
      default: () => new Date(Date.now() + 2 * 86400000),
    },
    cancelledAt: Date,
    cancelReason: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
  },
);

export default mongoose.model("MedicineOrder", medicineOrderSchema);
