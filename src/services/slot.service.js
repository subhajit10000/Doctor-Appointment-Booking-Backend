import Appointment from "../models/Appointment.js";
import env from "../config/env.js";
import {
  toMinutes,
  fromMinutes,
  slotInstant,
  weekdayOf,
  todayStr,
  addDays,
} from "../utils/clinicTime.js";

// Frees slots whose payment hold ran out. Called before any read/write that depends on slot occupancy.
export const releaseExpiredHolds = async (filter = {}) => {
  await Appointment.updateMany(
    { ...filter, status: "pending", holdExpiresAt: { $lte: new Date() } },
    { $set: { status: "expired", slotActive: false }, $unset: { slotKey: 1 } },
  );
};

// All slot start times a doctor works on a given weekday, ignoring bookings.
export const generateDaySlots = (doctor, dateStr) => {
  const day = weekdayOf(dateStr);
  const step = doctor.slotMinutes || 30;
  const out = [];
  for (const w of doctor.availability.filter((a) => a.day === day)) {
    for (let t = toMinutes(w.start); t + step <= toMinutes(w.end); t += step) {
      out.push({ startTime: fromMinutes(t), endTime: fromMinutes(t + step) });
    }
  }
  return out.sort((a, b) => a.startTime.localeCompare(b.startTime));
};

export const isWithinBookingWindow = (dateStr) => {
  const today = todayStr();
  return dateStr >= today && dateStr <= addDays(today, env.BOOKING_WINDOW_DAYS);
};

const withStatus = (doctor, dateStr, takenSet) => {
  const now = Date.now();
  return generateDaySlots(doctor, dateStr).map((s) => ({
    ...s,
    status:
      slotInstant(dateStr, s.startTime).getTime() <= now
        ? "past"
        : takenSet.has(s.startTime)
          ? "booked"
          : "available",
  }));
};

// Slots for a date with status "available" | "booked" | "past".
export const getSlotsForDate = async (doctor, dateStr) => {
  await releaseExpiredHolds({ doctor: doctor._id, date: dateStr });
  const taken = await Appointment.find({
    doctor: doctor._id,
    date: dateStr,
    slotActive: true,
  }).select("startTime");
  return withStatus(doctor, dateStr, new Set(taken.map((a) => a.startTime)));
};

// Open slot count for every date from `from` to `to` using just two queries, instead of one per day.
export const getOpenCounts = async (doctor, dates) => {
  await releaseExpiredHolds({ doctor: doctor._id });
  const taken = await Appointment.find({
    doctor: doctor._id,
    date: { $in: dates },
    slotActive: true,
  }).select("date startTime");
  const byDate = {};
  for (const t of taken) (byDate[t.date] ||= new Set()).add(t.startTime);
  return dates.map((date) => ({
    date,
    open: withStatus(doctor, date, byDate[date] || new Set()).filter(
      (s) => s.status === "available",
    ).length,
  }));
};
