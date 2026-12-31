import crypto from "crypto";
import env from "../config/env.js";
import ApiError from "../utils/ApiError.js";
import logger from "../utils/logger.js";

export const razorpayEnabled = () => Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
// "demo" never runs in production: without keys, bookings there simply can't be paid for.
export const paymentMode = () => (razorpayEnabled() ? "razorpay" : env.NODE_ENV === "production" ? "unavailable" : "demo");
export const razorpayKeyKind = () => (env.RAZORPAY_KEY_ID.startsWith("rzp_live_") ? "live" : "test");

export const logPaymentMode = () => {
    const mode = paymentMode();
    if (mode === "razorpay") logger.info(`Payments: Razorpay (${razorpayKeyKind()} keys)${env.RAZORPAY_WEBHOOK_SECRET ? ", webhook enabled" : ", webhook secret not set"}`);
    else if (mode === "demo") logger.info("Payments: DEMO mode (no RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET). No real money moves.");
    else logger.error("Payments: Razorpay keys are missing in production. Patients cannot pay until they are set.");
};

const authHeader = () => "Basic " + Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");

const rzp = async (method, path, body) => {
    let res;
    try {
        res = await fetch(`${env.RAZORPAY_API_BASE}${path}`, {
            method,
            headers: { Authorization: authHeader(), "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
        });
    } catch (e) {
        throw new ApiError(502, "Couldn't reach the payment provider. Please try again.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        logger.error(`Razorpay ${method} ${path} failed: ${res.status} ${JSON.stringify(data?.error || data)}`);
        throw new ApiError(502, data?.error?.description || "Payment provider error. Please try again.");
    }
    return data;
};

export const toPaise = (rupees) => Math.round(Number(rupees) * 100);

// Returns what the browser needs to start checkout for any rupee amount.
export const createAmountOrder = async ({ amountRupees, receipt, notes = {} }) => {
    const mode = paymentMode();
    if (mode === "unavailable") throw new ApiError(503, "Online payments aren't set up yet. Please contact the clinic.");
    const amount = toPaise(amountRupees);
    if (mode === "demo") return { mode: "demo", orderId: `demo_order_${receipt}`, amount, currency: "INR" };
    const order = await rzp("POST", "/orders", {
        amount,
        currency: "INR",
        receipt: String(receipt),
        notes,
    });
    return { mode: "razorpay", orderId: order.id, amount: order.amount, currency: order.currency, keyId: env.RAZORPAY_KEY_ID };
};

// Returns what the browser needs to start checkout.
export const createPaymentOrder = async (appointment) =>
    createAmountOrder({
        amountRupees: appointment.fee,
        receipt: String(appointment._id),
        notes: { appointmentId: String(appointment._id) },
    });

const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");
const safeEqual = (a, b) => {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Razorpay signs "order_id|payment_id" with the key secret.
export const verifyRazorpaySignature = ({ orderId, paymentId, signature }) =>
    Boolean(orderId && paymentId && signature) && safeEqual(hmac(env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`), signature);

// Webhooks are signed over the raw request body with the webhook secret.
export const verifyWebhookSignature = (rawBody, signature) =>
    Boolean(env.RAZORPAY_WEBHOOK_SECRET && rawBody && signature) && safeEqual(hmac(env.RAZORPAY_WEBHOOK_SECRET, rawBody), signature);

// Makes sure the money is actually captured (needed before it can be refunded). Safe if it already is.
export const ensureCaptured = async (paymentId, expectedPaise) => {
    const payment = await rzp("GET", `/payments/${paymentId}`);
    if (payment.order_id === undefined) throw new ApiError(400, "Payment could not be verified.");
    if (payment.status === "authorized") {
        await rzp("POST", `/payments/${paymentId}/capture`, { amount: payment.amount, currency: payment.currency });
    } else if (payment.status !== "captured") {
        throw new ApiError(402, "The payment was not completed.");
    }
    if (expectedPaise && payment.amount !== expectedPaise) throw new ApiError(400, "Payment amount does not match the appointment fee.");
    return payment;
};

// Refunds `rupees` of a payment. Returns the refund id.
export const refundGenericPayment = async ({ payment, id, rupees, notes = {} }) => {
    if (!(rupees > 0)) return null;
    if (payment?.provider === "razorpay" && payment.paymentId) {
        const refund = await rzp("POST", `/payments/${payment.paymentId}/refund`, {
            amount: toPaise(rupees),
            notes,
        });
        return refund.id;
    }
    return `demo_refund_${id}`;
};

export const refundPayment = async (appointment, rupees) =>
    refundGenericPayment({
        payment: appointment.payment,
        id: appointment._id,
        rupees,
        notes: { appointmentId: String(appointment._id), reason: "Appointment cancelled" },
    });

// What a cancellation costs. Patients lose CANCELLATION_FEE_PERCENT of what they paid; clinic-side cancellations are free.
export const cancellationBreakdown = (appointment, { byAdmin = false } = {}) => {
    if (appointment.paymentStatus !== "paid") return { fee: 0, refund: 0, percent: 0 };
    const paidPaise = toPaise(appointment.fee);
    const percent = byAdmin ? 0 : env.CANCELLATION_FEE_PERCENT;
    const feePaise = Math.round((paidPaise * percent) / 100);
    return { fee: feePaise / 100, refund: (paidPaise - feePaise) / 100, percent };
};
