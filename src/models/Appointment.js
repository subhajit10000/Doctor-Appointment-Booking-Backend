
import mongoose from "mongoose";

export const APPOINTMENT_STATUS = {
  PENDING: "pending", // Slot is held, waiting for payment
  CONFIRMED: "confirmed",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  EXPIRED: "expired", // Hold ran out before payment
};

const appointmentSchema = new mongoose.Schema(
  {
    patient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    doctor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Doctor",
      required: true,
      index: true,
    },

    // Clinic-local date and time, e.g. "2026-11-12" and "10:30".
    date: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },

    startTime: {
      type: String,
      required: true,
    },

    endTime: {
      type: String,
      required: true,
    },

    startsAt: {
      type: Date,
      required: true,
      index: true,
    },

    reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },

    fee: {
      type: Number,
      required: true,
      min: 0,
    },

    status: {
      type: String,
      enum: Object.values(APPOINTMENT_STATUS),
      default: APPOINTMENT_STATUS.PENDING,
      index: true,
    },

    paymentStatus: {
      type: String,
      enum: ["unpaid", "paid", "partially_refunded", "refunded"],
      default: "unpaid",
    },

    refundAmount: {
      type: Number,
      default: 0, // Rupees returned to the patient
    },

    cancellationFee: {
      type: Number,
      default: 0, // Rupees kept by the clinic on cancellation
    },

    payment: {
      provider: {
        type: String,
        enum: ["razorpay", "demo", null],
        default: null,
      },

      orderId: {
        type: String,
        default: null,
      },

      paymentId: {
        type: String,
        default: null,
      },

      refundId: {
        type: String,
        default: null,
      },

      paidAt: Date,
      refundedAt: Date,
    },

    holdExpiresAt: {
      type: Date,
      default: null,
    },

    cancelledAt: Date,

    cancelReason: {
      type: String,
      default: "",
    },

    // True while the slot is occupied (pending hold or confirmed).
    // Drives the unique index below.
    slotActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  },
);

// Add slotKey field.
appointmentSchema.add({
  slotKey: {
    type: String,
  },
});

// Hard guarantee against double booking.
// Two active appointments cannot share the same doctor, date, and start time.
appointmentSchema.index(
  { slotKey: 1 },
  {
    unique: true,
    sparse: true,
  },
);

// Generate slotKey only while the slot is active.
appointmentSchema.pre("save", function () {
  this.slotKey = this.slotActive
    ? `${this.doctor}_${this.date}_${this.startTime}`
    : undefined;
});

export default mongoose.model("Appointment", appointmentSchema);
