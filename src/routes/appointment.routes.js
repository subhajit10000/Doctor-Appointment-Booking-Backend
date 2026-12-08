import { Router } from "express";
import authMiddleware from "../middlewares/auth.middleware.js";
import authorize from "../middlewares/role.middleware.js";
import { config, createAppointment, createOrder, verifyPayment, myAppointments, getAppointment, cancel, adminList, adminSetStatus, adminStats, cancelPreview } from "../controllers/appointment.controller.js";

const router = Router();
router.get("/config", config);
router.use(authMiddleware);
router.get("/mine", myAppointments);
router.post("/", createAppointment);

// admin (declared before "/:id" so they are not mistaken for ids)
router.get("/admin/all", authorize("admin"), adminList);
router.get("/admin/stats", authorize("admin"), adminStats);
router.patch("/admin/:id/status", authorize("admin"), adminSetStatus);

router.get("/:id", getAppointment);
router.post("/:id/pay/order", createOrder);
router.post("/:id/pay/verify", verifyPayment);
router.get("/:id/cancel-preview", cancelPreview);
router.post("/:id/cancel", cancel);
export default router;
