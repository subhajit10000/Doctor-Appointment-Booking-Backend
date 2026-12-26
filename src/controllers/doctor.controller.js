import mongoose from "mongoose";
import Doctor from "../models/Doctor.js";
import Appointment from "../models/Appointment.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import ApiError from "../utils/ApiError.js";
import { uploadImage, deleteImage } from "../services/imageUpload.service.js";
import {
  getSlotsForDate,
  getOpenCounts,
  isWithinBookingWindow,
} from "../services/slot.service.js";
import {
  isValidDateStr,
  toMinutes,
  todayStr,
  addDays,
} from "../utils/clinicTime.js";
import env from "../config/env.js";

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SORTS = {
  fee_asc: { fee: 1 },
  fee_desc: { fee: -1 },
  experience: { experienceYears: -1 },
  name: { name: 1 },
};

export const listDoctors = asyncHandler(async (req, res) => {
  const { q, specialization, city, sort } = req.query;
  const filter = {};
  if (!(req.user?.role === "admin" && req.query.includeInactive === "true"))
    filter.isActive = true;
  if (typeof specialization === "string" && specialization)
    filter.specialization = specialization;
  if (typeof city === "string" && city) filter.city = city;
  if (typeof q === "string" && q.trim()) {
    const rx = new RegExp(escapeRegex(q.trim()), "i");
    filter.$or = [
      { name: rx },
      { specialization: rx },
      { clinic: rx },
      { city: rx },
    ];
  }
  const doctors = await Doctor.find(filter)
    .sort(SORTS[sort] || { name: 1 })
    .limit(200);
  res.json({ success: true, data: doctors });
});

export const getFilters = asyncHandler(async (req, res) => {
  const [specializations, cities] = await Promise.all([
    Doctor.distinct("specialization", { isActive: true }),
    Doctor.distinct("city", { isActive: true }),
  ]);
  res.json({
    success: true,
    data: {
      specializations: specializations.sort(),
      cities: cities.filter(Boolean).sort(),
    },
  });
});

const loadDoctor = async (id) => {
  if (!mongoose.isValidObjectId(id))
    throw new ApiError(404, "Doctor not found");
  const doctor = await Doctor.findById(id);
  if (!doctor) throw new ApiError(404, "Doctor not found");
  return doctor;
};

export const getDoctor = asyncHandler(async (req, res) => {
  const doctor = await loadDoctor(req.params.id);
  if (!doctor.isActive && req.user?.role !== "admin")
    throw new ApiError(404, "Doctor not found");
  res.json({ success: true, data: doctor });
});

export const getDoctorSlots = asyncHandler(async (req, res) => {
  const doctor = await loadDoctor(req.params.id);
  if (!doctor.isActive) throw new ApiError(404, "Doctor not found");
  const date = String(req.query.date || "");
  if (!isValidDateStr(date))
    throw new ApiError(400, "Provide a date as YYYY-MM-DD.");
  if (!isWithinBookingWindow(date)) {
    throw new ApiError(
      400,
      `You can book from today up to ${env.BOOKING_WINDOW_DAYS} days ahead.`,
    );
  }
  res.set("Cache-Control", "no-store");
  res.json({
    success: true,
    data: { date, slots: await getSlotsForDate(doctor, date) },
  });
});

// Lightweight calendar: which dates in the booking window have at least one open slot.
export const getDoctorCalendar = asyncHandler(async (req, res) => {
  const doctor = await loadDoctor(req.params.id);
  if (!doctor.isActive) throw new ApiError(404, "Doctor not found");
  const start = todayStr();
  const days = [];
  for (let i = 0; i <= env.BOOKING_WINDOW_DAYS; i++)
    days.push(addDays(start, i));
  const results = await getOpenCounts(doctor, days);
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: results });
});

// ---------- admin ----------
const parseJSON = (v, fallback) => {
  if (v === undefined) return fallback;
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    throw new ApiError(400, "Invalid data format.");
  }
};

const cleanAvailability = (raw) => {
  if (!Array.isArray(raw))
    throw new ApiError(400, "Availability must be a list.");
  if (raw.length === 0)
    throw new ApiError(
      400,
      "Add at least one working day so patients can book.",
    );
  const out = raw.map((w) => ({
    day: Number(w.day),
    start: String(w.start),
    end: String(w.end),
  }));
  for (const w of out) {
    if (!Number.isInteger(w.day) || w.day < 0 || w.day > 6)
      throw new ApiError(400, "Availability day must be 0-6.");
    if (
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(w.start) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(w.end)
    )
      throw new ApiError(400, "Availability times must look like 09:30.");
    if (toMinutes(w.end) <= toMinutes(w.start))
      throw new ApiError(
        400,
        "Availability end time must be after the start time.",
      );
  }
  return out;
};

const FIELDS = [
  "name",
  "specialization",
  "qualification",
  "about",
  "clinic",
  "city",
  "tagline",
];
const parseList = (v) => {
  const parsed = parseJSON(v, []);
  return (Array.isArray(parsed) ? parsed : String(parsed).split(","))
    .map((x) => String(x).trim())
    .filter(Boolean);
};
const applyBody = (doctor, body) => {
  for (const k of FIELDS)
    if (body[k] !== undefined) doctor[k] = String(body[k]);
  for (const k of ["experienceYears", "fee", "slotMinutes", "patientsTreated"])
    if (body[k] !== undefined && body[k] !== "") doctor[k] = Number(body[k]);
  if (body.languages !== undefined) doctor.languages = parseList(body.languages);
  if (body.consultationModes !== undefined)
    doctor.consultationModes = parseList(body.consultationModes);
  if (body.certifications !== undefined)
    doctor.certifications = parseList(body.certifications);
  if (body.specialtiesAndProcedures !== undefined)
    doctor.specialtiesAndProcedures = parseList(body.specialtiesAndProcedures);
  if (body.education !== undefined) {
    const edu = parseJSON(body.education, []);
    if (Array.isArray(edu))
      doctor.education = edu.filter((e) => e?.degree && e?.institution);
  }
  if (body.awards !== undefined) {
    const awards = parseJSON(body.awards, []);
    if (Array.isArray(awards))
      doctor.awards = awards.filter((a) => a?.title);
  }
  if (body.publications !== undefined) {
    const pubs = parseJSON(body.publications, []);
    if (Array.isArray(pubs))
      doctor.publications = pubs.filter((p) => p?.title);
  }
  if (body.availability !== undefined)
    doctor.availability = cleanAvailability(parseJSON(body.availability, []));
  if (body.isActive !== undefined)
    doctor.isActive = body.isActive === true || body.isActive === "true";
  if (body.photo !== undefined && !doctor.photoPublicId)
    doctor.photo = String(body.photo);
};

export const addDoctorReview = asyncHandler(async (req, res) => {
  const doctor = await loadDoctor(req.params.id);
  if (!doctor.isActive) throw new ApiError(404, "Doctor not found");
  const rating = Number(req.body?.rating);
  const comment = String(req.body?.comment || "").trim().slice(0, 600);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5)
    throw new ApiError(400, "Rating must be a whole number from 1 to 5.");
  if (!comment)
    throw new ApiError(400, "Please write a short review comment.");

  const hasAppointment = await Appointment.exists({
    patient: req.user._id,
    doctor: doctor._id,
    status: { $in: ["confirmed", "completed"] },
  });
  const patientName = `${req.user.firstName || "Patient"} ${(req.user.lastName || "")[0] ? `${req.user.lastName[0]}.` : ""}`.trim();
  const existingIdx = doctor.patientReviews.findIndex(
    (r) => r.user && String(r.user) === String(req.user._id),
  );
  const reviewObj = {
    user: req.user._id,
    patientName,
    rating,
    comment,
    verified: Boolean(hasAppointment),
    createdAt: new Date(),
  };
  if (existingIdx >= 0) doctor.patientReviews[existingIdx] = reviewObj;
  else doctor.patientReviews.unshift(reviewObj);

  const count = doctor.patientReviews.length;
  const avg =
    count > 0
      ? Math.round(
          (doctor.patientReviews.reduce((sum, r) => sum + r.rating, 0) / count) *
            10,
        ) / 10
      : 4.8;
  doctor.reviewsCount = count;
  doctor.rating = avg;
  await doctor.save();
  res.status(201).json({
    success: true,
    message: "Thank you for reviewing this doctor.",
    data: doctor,
  });
});

export const createDoctor = asyncHandler(async (req, res) => {
  const doctor = new Doctor();
  applyBody(doctor, req.body || {});
  if (req.file) {
    const up = await uploadImage(req.file.buffer, "medpulse/doctors");
    doctor.photo = up.url;
    doctor.photoPublicId = up.publicId;
  }
  await doctor.save();
  res
    .status(201)
    .json({ success: true, message: "Doctor added", data: doctor });
});

export const updateDoctor = asyncHandler(async (req, res) => {
  const doctor = await loadDoctor(req.params.id);
  applyBody(doctor, req.body || {});
  if (req.file) {
    const up = await uploadImage(req.file.buffer, "medpulse/doctors");
    await deleteImage(doctor.photoPublicId);
    doctor.photo = up.url;
    doctor.photoPublicId = up.publicId;
  }
  await doctor.save();
  res.json({ success: true, message: "Doctor updated", data: doctor });
});

export const deleteDoctor = asyncHandler(async (req, res) => {
  const doctor = await loadDoctor(req.params.id);
  const upcoming = await Appointment.countDocuments({
    doctor: doctor._id,
    slotActive: true,
  });
  if (upcoming > 0)
    throw new ApiError(
      409,
      "This doctor has active appointments. Deactivate the doctor instead, or cancel those appointments first.",
    );
  await deleteImage(doctor.photoPublicId);
  await doctor.deleteOne();
  res.json({ success: true, message: "Doctor deleted" });
});
