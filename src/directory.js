// Mock company directory. Loads data/directory.local.json if present (gitignored,
// for real demo phone numbers), otherwise the committed fictional data.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");

function load() {
  const local = path.join(dataDir, "directory.local.json");
  const file = fs.existsSync(local) ? local : path.join(dataDir, "directory.json");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

const db = load();

export const normalize = (s) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export const companyName = db.company;

export function findEmployee({ employeeId, name } = {}) {
  if (employeeId) {
    const id = normalize(employeeId).replace(/ /g, "").toUpperCase();
    const hit = db.employees.find((e) => e.employeeId === id);
    if (hit) return hit;
  }
  if (name) {
    const n = normalize(name);
    const exact = db.employees.filter((e) => normalize(e.name) === n);
    if (exact.length === 1) return exact[0];
    // Allow "Priya" or "Raman" alone only if it is unambiguous.
    const partial = db.employees.filter((e) => normalize(e.name).split(" ").some((part) => n.split(" ").includes(part)));
    if (partial.length === 1) return partial[0];
  }
  return null;
}

export function findByPhone(phone) {
  if (!phone) return null;
  return db.employees.find((e) => e.registeredPhone === phone) || null;
}

// Loose comparison for spoken answers ("Dan Okafor" vs "Daniel Okafor", "Bangalore" vs "Bengaluru").
const ALIASES = { bangalore: "bengaluru", nyc: "new york", "new york city": "new york", dan: "daniel" };
const canon = (s) => normalize(s).split(" ").map((w) => ALIASES[w] || w).join(" ");

export function detailMatches(employee, field, value) {
  const expected = employee[field];
  if (!expected) return false;
  const a = canon(expected);
  const b = canon(ALIASES[normalize(value)] || value);
  if (!b) return false;
  if (a === b) return true;
  // Accept a surname-only or first-name-only answer for people fields.
  if (field === "manager") return a.split(" ").some((w) => w.length > 2 && b.split(" ").includes(w));
  return a.includes(b) && b.length >= 3;
}

export function serviceStatus(service) {
  if (!service) return db.services;
  const key = normalize(service).split(" ")[0];
  return db.services[key] ? { [key]: db.services[key] } : db.services;
}

// In-memory "writes" for the demo.
export function setAccountStatus(employee, status) {
  employee.accountStatus = status;
}

let ticketSeq = 3000;
export const tickets = [];
export function createTicket({ employeeId, category, summary, security = false }) {
  const t = { id: `T-${++ticketSeq}`, employeeId: employeeId || null, category, summary, security, createdAt: new Date().toISOString() };
  tickets.push(t);
  return t;
}
