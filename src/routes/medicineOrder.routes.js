import { Router } from "express";
import authMiddleware from "../middlewares/auth.middleware.js";
import authorize from "../middlewares/role.middleware.js";
import {
  createMedicineOrder,
  createOrderPayment,
  verifyOrderPayment,
  myMedicineOrders,
  getMedicineOrder,
  cancelMedicineOrder,
  adminListOrders,
  adminUpdateOrderStatus,
} from "../controllers/medicineOrder.controller.js";

const router = Router();
router.use(authMiddleware);

router.get("/mine", myMedicineOrders);
router.post("/", createMedicineOrder);

router.get("/admin/all", authorize("admin"), adminListOrders);
router.patch("/admin/:id/status", authorize("admin"), adminUpdateOrderStatus);

router.get("/:id", getMedicineOrder);
router.post("/:id/pay/order", createOrderPayment);
router.post("/:id/pay/verify", verifyOrderPayment);
router.post("/:id/cancel", cancelMedicineOrder);

export default router;
