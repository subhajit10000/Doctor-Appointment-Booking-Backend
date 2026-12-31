import { Router } from "express";
import authMiddleware from "../middlewares/auth.middleware.js";
import optionalAuth from "../middlewares/optionalAuth.middleware.js";
import authorize from "../middlewares/role.middleware.js";
import upload from "../middlewares/upload.middleware.js";
import { listDoctors, getFilters, getDoctor, getDoctorSlots, getDoctorCalendar, addDoctorReview, createDoctor, updateDoctor, deleteDoctor } from "../controllers/doctor.controller.js";

const router = Router();
router.get("/", optionalAuth, listDoctors);
router.get("/filters", getFilters);
router.get("/:id", optionalAuth, getDoctor);
router.get("/:id/slots", getDoctorSlots);
router.get("/:id/calendar", getDoctorCalendar);
router.post("/:id/reviews", authMiddleware, addDoctorReview);
router.post("/", authMiddleware, authorize("admin"), upload.single("photo"), createDoctor);
router.patch("/:id", authMiddleware, authorize("admin"), upload.single("photo"), updateDoctor);
router.delete("/:id", authMiddleware, authorize("admin"), deleteDoctor);
export default router;
