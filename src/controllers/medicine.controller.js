import mongoose from "mongoose";
import Medicine, { DOSAGE_FORMS } from "../models/Medicine.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import ApiError from "../utils/ApiError.js";

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const SORTS = {
  popular: { reviewsCount: -1, rating: -1 },
  price_asc: { discountPrice: 1 },
  price_desc: { discountPrice: -1 },
  rating: { rating: -1, reviewsCount: -1 },
  name: { name: 1 },
};

export const listMedicines = asyncHandler(async (req, res) => {
  const { q, category, dosageForm, rx, sort } = req.query;
  const filter = {};
  if (!(req.user?.role === "admin" && req.query.includeInactive === "true")) {
    filter.isActive = true;
  }
  if (typeof category === "string" && category) filter.category = category;
  if (typeof dosageForm === "string" && dosageForm) filter.dosageForm = dosageForm;
  if (rx === "true") filter.requiresPrescription = true;
  else if (rx === "false") filter.requiresPrescription = false;

  if (typeof q === "string" && q.trim()) {
    const rxSearch = new RegExp(escapeRegex(q.trim()), "i");
    filter.$or = [
      { name: rxSearch },
      { genericName: rxSearch },
      { brand: rxSearch },
      { category: rxSearch },
      { description: rxSearch },
    ];
  }

  const medicines = await Medicine.find(filter)
    .sort(SORTS[sort] || SORTS.popular)
    .limit(200);

  res.json({ success: true, data: medicines });
});

export const getMedicineFilters = asyncHandler(async (req, res) => {
  const [categories, dosageForms] = await Promise.all([
    Medicine.distinct("category", { isActive: true }),
    Medicine.distinct("dosageForm", { isActive: true }),
  ]);
  res.json({
    success: true,
    data: {
      categories: categories.filter(Boolean).sort(),
      dosageForms: dosageForms.filter(Boolean).sort(),
    },
  });
});

const loadMedicine = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(404, "Medicine not found");
  const m = await Medicine.findById(id);
  if (!m) throw new ApiError(404, "Medicine not found");
  return m;
};

export const getMedicine = asyncHandler(async (req, res) => {
  const m = await loadMedicine(req.params.id);
  if (!m.isActive && req.user?.role !== "admin") throw new ApiError(404, "Medicine not found");
  res.json({ success: true, data: m });
});

const parseList = (v) => {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
};

const STR_FIELDS = ["name", "genericName", "brand", "category", "packSize", "description", "usageDirections", "badge", "image"];
const NUM_FIELDS = ["price", "discountPrice", "stock"];

const applyMedicineBody = (m, body) => {
  for (const k of STR_FIELDS) {
    if (body[k] !== undefined) m[k] = String(body[k]).trim();
  }
  for (const k of NUM_FIELDS) {
    if (body[k] !== undefined && body[k] !== "") m[k] = Number(body[k]);
  }
  if (body.dosageForm !== undefined) {
    if (!DOSAGE_FORMS.includes(body.dosageForm)) {
      throw new ApiError(400, "Invalid dosage form.");
    }
    m.dosageForm = body.dosageForm;
  }
  if (body.requiresPrescription !== undefined) {
    m.requiresPrescription = body.requiresPrescription === true || body.requiresPrescription === "true";
  }
  if (body.isActive !== undefined) {
    m.isActive = body.isActive === true || body.isActive === "true";
  }
  if (body.activeIngredients !== undefined) {
    m.activeIngredients = parseList(body.activeIngredients);
  }
  if (body.sideEffects !== undefined) {
    m.sideEffects = parseList(body.sideEffects);
  }
  if (m.discountPrice === undefined || Number.isNaN(m.discountPrice)) {
    m.discountPrice = m.price;
  }
  if (m.discountPrice > m.price) {
    m.price = m.discountPrice;
  }
};

export const createMedicine = asyncHandler(async (req, res) => {
  const m = new Medicine();
  applyMedicineBody(m, req.body || {});
  await m.save();
  res.status(201).json({ success: true, message: "Medicine added", data: m });
});

export const updateMedicine = asyncHandler(async (req, res) => {
  const m = await loadMedicine(req.params.id);
  applyMedicineBody(m, req.body || {});
  await m.save();
  res.json({ success: true, message: "Medicine updated", data: m });
});

export const deleteMedicine = asyncHandler(async (req, res) => {
  const m = await loadMedicine(req.params.id);
  await m.deleteOne();
  res.json({ success: true, message: "Medicine deleted" });
});
