
import mongoose from "mongoose";

const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

// One working window on one weekday (0 = Sunday ... 6 = Saturday).
const availabilitySchema = new mongoose.Schema(
  {
    day: {
      type: Number,
      min: 0,
      max: 6,
      required: true,
    },

    start: {
      type: String,
      match: timeRegex,
      required: true,
    },

    end: {
      type: String,
      match: timeRegex,
      required: true,
    },
  },
  {
    _id: false,
  }
);

// Used when a doctor is created without working hours:
// Monday to Saturday, 10:00 to 17:00.
export const DEFAULT_AVAILABILITY = () =>
  [1, 2, 3, 4, 5, 6].map((day) => ({
    day,
    start: "10:00",
    end: "17:00",
  }));

const doctorSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },

    specialization: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
      index: true,
    },

    qualification: {
      type: String,
      trim: true,
      maxlength: 120,
      default: "",
    },

    experienceYears: {
      type: Number,
      min: 0,
      max: 70,
      default: 0,
    },

    fee: {
      type: Number,
      required: true,
      min: 0, // In rupees
    },

    about: {
      type: String,
      trim: true,
      maxlength: 1500,
      default: "",
    },

    languages: [
      {
        type: String,
        trim: true,
      },
    ],

    clinic: {
      type: String,
      trim: true,
      maxlength: 120,
      default: "",
    },

    city: {
      type: String,
      trim: true,
      maxlength: 60,
      default: "",
    },

    photo: {
      type: String,
      default: "",
    },

    photoPublicId: {
      type: String,
      default: "",
    },

    slotMinutes: {
      type: Number,
      min: 10,
      max: 120,
      default: 30,
    },

    availability: {
      type: [availabilitySchema],
      default: DEFAULT_AVAILABILITY,
    },

    tagline: {
      type: String,
      trim: true,
      maxlength: 180,
      default: "",
    },

    rating: {
      type: Number,
      min: 0,
      max: 5,
      default: 4.8,
    },

    reviewsCount: {
      type: Number,
      min: 0,
      default: 0,
    },

    patientsTreated: {
      type: Number,
      min: 0,
      default: 1200,
    },

    consultationModes: {
      type: [String],
      default: () => ["In-Clinic", "Video"],
    },

    education: {
      type: [
        new mongoose.Schema(
          {
            degree: { type: String, trim: true, required: true },
            institution: { type: String, trim: true, required: true },
            year: { type: Number },
          },
          { _id: false },
        ),
      ],
      default: [],
    },

    certifications: {
      type: [{ type: String, trim: true }],
      default: [],
    },

    awards: {
      type: [
        new mongoose.Schema(
          {
            title: { type: String, trim: true, required: true },
            year: { type: Number },
            issuer: { type: String, trim: true, default: "" },
          },
          { _id: false },
        ),
      ],
      default: [],
    },

    specialtiesAndProcedures: {
      type: [{ type: String, trim: true }],
      default: [],
    },

    publications: {
      type: [
        new mongoose.Schema(
          {
            title: { type: String, trim: true, required: true },
            journal: { type: String, trim: true, default: "" },
            year: { type: Number },
          },
          { _id: false },
        ),
      ],
      default: [],
    },

    patientReviews: {
      type: [
        new mongoose.Schema({
          user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
          patientName: { type: String, trim: true, required: true },
          rating: { type: Number, min: 1, max: 5, required: true },
          comment: { type: String, trim: true, maxlength: 600, default: "" },
          verified: { type: Boolean, default: true },
          createdAt: { type: Date, default: Date.now },
        }),
      ],
      default: [],
    },

    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

export default mongoose.model("Doctor", doctorSchema);
