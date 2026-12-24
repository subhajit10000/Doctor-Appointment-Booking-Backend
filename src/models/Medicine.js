import mongoose from "mongoose";

export const DOSAGE_FORMS = [
  "Tablet",
  "Capsule",
  "Syrup",
  "Cream",
  "Drops",
  "Inhaler",
  "Powder",
  "Device",
];

const medicineSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
      index: true,
    },
    genericName: {
      type: String,
      trim: true,
      maxlength: 120,
      default: "",
    },
    brand: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },
    category: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
      index: true,
    },
    dosageForm: {
      type: String,
      enum: DOSAGE_FORMS,
      default: "Tablet",
    },
    packSize: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },
    price: {
      type: Number,
      required: true,
      min: 0,
    },
    discountPrice: {
      type: Number,
      required: true,
      min: 0,
    },
    stock: {
      type: Number,
      min: 0,
      default: 50,
    },
    requiresPrescription: {
      type: Boolean,
      default: false,
      index: true,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1500,
      default: "",
    },
    usageDirections: {
      type: String,
      trim: true,
      maxlength: 600,
      default: "",
    },
    activeIngredients: {
      type: [{ type: String, trim: true }],
      default: [],
    },
    sideEffects: {
      type: [{ type: String, trim: true }],
      default: [],
    },
    badge: {
      type: String,
      trim: true,
      maxlength: 40,
      default: "",
    },
    rating: {
      type: Number,
      min: 0,
      max: 5,
      default: 4.7,
    },
    reviewsCount: {
      type: Number,
      min: 0,
      default: 32,
    },
    image: {
      type: String,
      default: "",
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    timestamps: true,
  },
);

export default mongoose.model("Medicine", medicineSchema);
