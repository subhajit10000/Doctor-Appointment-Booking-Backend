import { Router } from "express";
import { razorpayWebhook } from "../controllers/appointment.controller.js";

const router = Router();
// Called by Razorpay, not by browsers: authenticated by its signature, not by a login.
router.post("/razorpay/webhook", razorpayWebhook);
export default router;
