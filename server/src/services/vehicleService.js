// Single-vehicle workspace: every feature scopes its rows to "the" vehicle,
// which is always the first (and only) row in `vehicles`. This service owns
// that read so the "first row is the vehicle" assumption lives in one place —
// if multi-vehicle support ever lands, this is the read path to change.
//
// The one deliberate exception is `initDatabase.js`, whose seeding queries look
// for an existing vehicle in order to decide whether to CREATE one. That is a
// different question (does a row exist yet?) than "give me the vehicle," so it
// stays inline; a missing vehicle there is normal, not an error.

import { db } from "../database.js";
import { EMPTY_APPLICABILITY_PROFILE, profileFromVehicleRow } from "./vehicleApplicabilityProfile.js";

/**
 * Return the workspace's vehicle row (id + profile columns).
 *
 * Throws when no vehicle row exists yet (the database was not initialized
 * through `initDatabase.js`), so callers can rely on a valid record.
 */
export function getVehicle() {
  const vehicle = db
    .prepare(`
      SELECT
        id,
        year,
        make,
        model,
        trim,
        engine,
        engine_code,
        build_plant,
        transmission_code,
        has_vsc,
        has_smart_key
      FROM vehicles
      ORDER BY id ASC
      LIMIT 1
    `)
    .get();

  if (!vehicle) {
    throw new Error("No vehicle record exists yet.");
  }

  return vehicle;
}

/** Return just the id of the workspace's vehicle. Throws when none exists. */
export function getVehicleId() {
  return getVehicle().id;
}

/**
 * The vehicle's variant details (Settings -> Variant details) as the evidence
 * check reads them. Never throws: with no vehicle row, or a database the
 * profile columns are missing from, every value is unknown -- which the
 * applicability check treats as "cannot be confirmed", never as a match.
 *
 * @returns {import("./vehicleApplicabilityProfile.js").ApplicabilityProfile}
 */
export function getApplicabilityProfile() {
  try {
    return profileFromVehicleRow(getVehicle());
  } catch {
    return { ...EMPTY_APPLICABILITY_PROFILE };
  }
}
