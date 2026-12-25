import { Router } from "express";
import authMiddleware from "../middlewares/auth.middleware.js";
import optionalAuth from "../middlewares/optionalAuth.middleware.js";
import authorize from "../middlewares/role.middleware.js";
import {
  listMedicines,
  getMedicineFilters,
  getMedicine,
  createMedicine,
  updateMedicine,
  deleteMedicine,
} from "../controllers/medicine.controller.js";

const router = Router();
router.get("/", optionalAuth, listMedicines);
router.get("/filters", getMedicineFilters);
router.get("/:id", optionalAuth, getMedicine);
router.post("/", authMiddleware, authorize("admin"), createMedicine);
router.patch("/:id", authMiddleware, authorize("admin"), updateMedicine);
router.delete("/:id", authMiddleware, authorize("admin"), deleteMedicine);

export default router;
