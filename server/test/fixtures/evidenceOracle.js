// Must-reject / must-accept oracle for the two evidence verifiers.
//
// Every expectation is written from what the manual MEANS, never from what the
// verifier happens to do today. Rows the verifier gets wrong today carry a
// `todo` naming the audit finding; evidenceOracle.test.js reports them as todo
// so the suite stays green while every known defect stays visible by ID.
//
// Rules for this table:
//   - A fix removes `todo` from the rows it fixes. A row is never deleted or
//     re-labelled to make a fix pass.
//   - `finding: "control"` rows are must-accept (or must-reject) guards against
//     a fix that over-corrects. A control never carries `todo`.
//   - The repository is public. Every string here is a short SYNTHETIC
//     manual-style line written for this table; never paste real manual text or
//     a captured model reply into it.
//   - No control depends on cross-unit conversion (37 N*m grounding 27 ft-lbf):
//     whether conversion stays is owner decision D1 in the 2026-10-18 plan.
//
// Row shape:
//   id        unique, stable label
//   verifier  "ask" (verifyEvidence + deriveEvidenceStatus) or
//             "planner" (verifyClaims)
//   channel   Ask: the reply channel the item arrives on ("documentSupported"
//             or "generalGuidance"). Planner: the claim `kind`.
//   chunkText the passage the model was shown (Ask chunkText / planner
//             evidenceText); null for generalGuidance, which cites nothing
//   quote     the model's evidenceQuote; null for generalGuidance
//   claim     the model's claim (for generalGuidance, the guidance line)
//   task      planner only: the task title the claim is filed under
//   itemName  planner only, required_tool / required_part claims
//   expect    "accept" or "reject"
//   finding   audit finding ID, or "control"
//   todo      present only while the verifier gets this row wrong today
//   note      why the expectation holds

/**
 * @typedef {object} EvidenceOracleRow
 * @property {string} id
 * @property {"ask" | "planner"} verifier
 * @property {string} channel
 * @property {string | null} chunkText
 * @property {string | null} quote
 * @property {string} claim
 * @property {string} [task]
 * @property {string} [itemName]
 * @property {"accept" | "reject"} expect
 * @property {string} finding
 * @property {string} [todo]
 * @property {string} note
 */

// ---- F4 (column headers): shared SYNTHETIC tables ----
// Invented for this table; nothing here is manual text. Each chunk prints its
// column header once, then rows of cells. Quote shapes cut from F4_RIDE:
//   FULL      the header and both cells of the first row
//   CUT       the header and only the first cell (the shape that used to be
//             rejected, because the chunk's own full row read as a sibling)
//   HDRCUT    starts inside the header, so it prints only "Rear"
//   STRIPPED  the row without any header
//   TWO_ROW   FULL plus the next row, whose label carries no header of its own
const F4_RIDE =
  "Strut mount adjustment. Ride height (unloaded): Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.) " +
  "Wagon 320 mm (12.6 in.) 305 mm (12.0 in.) Add 10 mm for the winter package.";
const F4_RIDE_FULL = "Ride height (unloaded): Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.)";
const F4_RIDE_CUT = "Front Rear Sedan 310 mm (12.2 in.)";
const F4_RIDE_HDRCUT = "Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.)";
const F4_RIDE_STRIPPED = "Sedan 310 mm (12.2 in.) 295 mm (11.6 in.)";
const F4_RIDE_VALUES_ONLY = "310 mm (12.2 in.) 295 mm (11.6 in.)";
const F4_RIDE_TWO_ROW =
  "Ride height (unloaded): Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.) " +
  "Wagon 320 mm (12.6 in.) 305 mm (12.0 in.)";
// The label sentence runs back through unrelated words: a foreign "lower", and
// "Rear" printed again before the real header (a reference-marks list).
const F4_RIDE_PRELUDE =
  "Reference marks: A lower link pin offset B Rear subframe pin offset " +
  "Ride height (unloaded): Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.) " +
  "Wagon 320 mm (12.6 in.) 305 mm (12.0 in.)";
// A third cell under two headers: a footnoted value the verifier cannot place.
const F4_RIDE_FOOT =
  "Ride height (unloaded): Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.) 290 mm (11.4 in.)*. " +
  "* Winter package.";
const F4_RIDE_FOOT_QUOTE =
  "Ride height (unloaded): Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.) 290 mm (11.4 in.)";
// Both columns print the same figure.
const F4_TIRE =
  "Tire service data. Tire pressure: Front Rear 230 kPa (33 psi) 230 kPa (33 psi). Check the tires cold.";
const F4_TIRE_FULL = "Tire pressure: Front Rear 230 kPa (33 psi) 230 kPa (33 psi)";
// Ranges as cells, under a released/depressed header.
const F4_PEDAL =
  "Reference (normal condition): Pedal Fully Released Pedal Fully Depressed " +
  "Sensor Alpha 0.6 to 1.2 V 3.4 to 4.8 V Sensor Beta 2.2 to 3.2 V 4.7 to 5.1 V";
const F4_PEDAL_ROW1 = "Pedal Fully Released Pedal Fully Depressed Sensor Alpha 0.6 to 1.2 V 3.4 to 4.8 V";
// A torque noun, so the claim's subject IS parsed and the subject check runs.
const F4_HUB =
  "Hub assembly. Hub nut torque: Front Rear Sedan 120 N*m (89 ft.*lbf) 90 N*m (66 ft.*lbf) " +
  "Wagon 130 N*m (96 ft.*lbf) 95 N*m (70 ft.*lbf)";
const F4_HUB_TWO_ROW =
  "Hub nut torque: Front Rear Sedan 120 N*m (89 ft.*lbf) 90 N*m (66 ft.*lbf) " +
  "Wagon 130 N*m (96 ft.*lbf) 95 N*m (70 ft.*lbf)";
// Not a column table: the scope guard for the same-row sibling exclusion.
const F4_ROTOR =
  "Rotor service. Minimum rotor thickness: 23.0 mm (0.906 in.) Replace the rotor below this.";
// The row name begins with a header word ("Front axle bracket"), so the nearest
// "Front"/"Rear" occurrences to the values read as Rear, Front: the wrong order.
const F4_AXLE =
  "Ride height (unloaded): Front Rear Front axle bracket 310 mm (12.2 in.) 295 mm (11.6 in.)";
// Two rows share a first cell: only the label tells them apart.
const F4_RIDE_SAME =
  "Ride height (unloaded): Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.) " +
  "Coupe 310 mm (12.2 in.) 290 mm (11.4 in.)";
// An earlier SENTENCE prints "front and rear" too; it is not part of the header.
const F4_RIDE_TIRES =
  "Check the front and rear tires. Ride height: Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.)";
const F4_RIDE_TIRES_QUOTE = "Ride height: Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.)";
// A column table followed by a non-column row whose LAST cell, "10 mm", also occurs
// inside the column row's "310 mm". A quote of just that cell is tied to no row.
const F4_RIDE_SPACER =
  "Ride height (unloaded): Front Rear Sedan 310 mm (12.2 in.) 295 mm (11.6 in.) Spacer thickness 5 mm 10 mm";
// A PART NAME that contains both words of a group ("Rear ... x Front ..."): read as a
// header it would turn a correct torque claim into a wrong-column or unresolved one.
const F4_MOUNT_QUOTE = "Rear mount insulator x Front crossmember bolt 55 N*m 561 kgf*cm 41 ft.*lbf";
const F4_MOUNT = `Engine mount torque. ${F4_MOUNT_QUOTE}. Next item.`;
const F4_MOUNT_TWO_UNITS_QUOTE = "Rear mount insulator x Front crossmember bolt 55 N*m 41 ft.*lbf";
const F4_MOUNT_TWO_UNITS = `Engine mount torque. ${F4_MOUNT_TWO_UNITS_QUOTE}. Next item.`;
// Other groups and a four-alternative header (standard / minimum / maximum / limit).
const F4_DISC =
  "Brake service. Disc thickness Standard Minimum Maximum 25.0 mm 23.0 mm 26.0 mm Replace the disc below the minimum.";
const F4_DISC_QUOTE = "Disc thickness Standard Minimum Maximum 25.0 mm 23.0 mm 26.0 mm";
const F4_VALVE = "Valve service. Valve clearance: Intake Exhaust 0.19 mm 0.30 mm. Adjust if outside the range.";
const F4_VALVE_QUOTE = "Valve clearance: Intake Exhaust 0.19 mm 0.30 mm";
// The column row is NOT the first row of the chunk.
const F4_RIDE_SECOND = `Spacer thickness 5 mm 10 mm. ${F4_RIDE}`;
// Bare numbers under a unit header ("(N*m)"): the cells carry no unit of their own.
const F4_HUB_BARE = "Hub nut torque (N*m): Front Rear Sedan 120 90 Wagon 130 95";
const F4_HUB_BARE_QUOTE = "Hub nut torque (N*m): Front Rear Sedan 120 90";
// A tolerance, "1.5° +/- 0.3°", is ONE value: split at the "+/-" it reads as two
// cells under the two-word header "left and right", and a claim stating the
// tolerance would then name figures under different columns.
const F4_CAMBER =
  "Camber check. Difference between left and right camber: 1.5° +/- 0.3° (1°30'). " +
  "Adjust the cam bolt if it is outside this range.";
const F4_CAMBER_QUOTE = "Difference between left and right camber: 1.5° +/- 0.3°";
// Prose that merely CONTAINS both words of a group, followed by one value: not a
// table at all. A rule that treated "a header run but not one cell per column" as
// a table the verifier cannot read would reject these legitimate specifications.
const F4_RACK =
  "Boot inspection. Height difference between the right and left strut caps: 2.0 mm (0.079 in.) or less. " +
  "If the difference is greater, replace the cap.";
const F4_RACK_QUOTE = "Height difference between the right and left strut caps: 2.0 mm (0.079 in.) or less";
const F4_SPEED =
  "Wheel speed check. Difference between front and rear wheel speed: 2 km/h (1.2 mph) or less. " +
  "Inspect the sensors if it is greater.";
const F4_SPEED_QUOTE = "Difference between front and rear wheel speed: 2 km/h (1.2 mph) or less";

/** The synthetic F4 tables, shared with columnAwareClaims.test.js so neither copy can drift. */
export const F4_TABLES = {
  ride: F4_RIDE,
  rideFull: F4_RIDE_FULL,
  rideCut: F4_RIDE_CUT,
  rideHeaderCut: F4_RIDE_HDRCUT,
  rideStripped: F4_RIDE_STRIPPED,
  rideValuesOnly: F4_RIDE_VALUES_ONLY,
  rideTwoRow: F4_RIDE_TWO_ROW,
  ridePrelude: F4_RIDE_PRELUDE,
  rideFoot: F4_RIDE_FOOT,
  rideFootQuote: F4_RIDE_FOOT_QUOTE,
  rideSame: F4_RIDE_SAME,
  rideSpacer: F4_RIDE_SPACER,
  rideSecond: F4_RIDE_SECOND,
  mount: F4_MOUNT,
  mountQuote: F4_MOUNT_QUOTE,
  mountTwoUnits: F4_MOUNT_TWO_UNITS,
  mountTwoUnitsQuote: F4_MOUNT_TWO_UNITS_QUOTE,
  disc: F4_DISC,
  discQuote: F4_DISC_QUOTE,
  valve: F4_VALVE,
  valveQuote: F4_VALVE_QUOTE,
  rideTires: F4_RIDE_TIRES,
  rideTiresQuote: F4_RIDE_TIRES_QUOTE,
  tire: F4_TIRE,
  tireFull: F4_TIRE_FULL,
  pedal: F4_PEDAL,
  pedalRow1: F4_PEDAL_ROW1,
  hub: F4_HUB,
  hubTwoRow: F4_HUB_TWO_ROW,
  hubBare: F4_HUB_BARE,
  hubBareQuote: F4_HUB_BARE_QUOTE,
  rotor: F4_ROTOR,
  axle: F4_AXLE,
  camber: F4_CAMBER,
  camberQuote: F4_CAMBER_QUOTE,
  rack: F4_RACK,
  rackQuote: F4_RACK_QUOTE,
  speed: F4_SPEED,
  speedQuote: F4_SPEED_QUOTE,
};

/** @type {EvidenceOracleRow[]} */
export const ASK_ORACLE = [
  // ---- 1A-01: the max(0.51, 2%) floor is applied in canonical mm and litres ----
  {
    id: "A1-runout-10x",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Disc runout: Maximum 0.05 mm. If the runout is greater than the maximum, replace the disc.",
    quote: "Disc runout: Maximum 0.05 mm",
    claim: "The maximum disc runout is 0.5 mm.",
    expect: "reject",
    finding: "1A-01",
    note: "0.5 mm is ten times the printed 0.05 mm limit.",
  },
  {
    id: "A2-pad-minimum-halved",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum brake pad thickness 1.0 mm. Replace the pads if less than the minimum.",
    quote: "Minimum brake pad thickness 1.0 mm",
    claim: "The minimum brake pad thickness is 0.5 mm.",
    expect: "reject",
    finding: "1A-01",
    note: "Half the printed minimum pad thickness.",
  },
  {
    id: "A3-spark-plug-gap",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Spark plug electrode gap 1.0 to 1.1 mm.",
    quote: "Spark plug electrode gap 1.0 to 1.1 mm",
    claim: "The spark plug electrode gap is 1.6 mm.",
    expect: "reject",
    finding: "1A-01",
    note: "1.6 mm is outside the printed 1.0 to 1.1 mm range.",
  },
  {
    id: "A4-oil-capacity-plus-half-litre",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Engine oil capacity (with oil filter change) 4.2 liters.",
    quote: "Engine oil capacity (with oil filter change) 4.2 liters",
    claim: "The engine oil capacity is 4.7 liters.",
    expect: "reject",
    finding: "1A-01",
    note: "Half a litre over the printed capacity overfills the engine.",
  },
  {
    id: "A5-valve-clearance-tripled",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Intake valve clearance (cold) 0.19 to 0.29 mm.",
    quote: "Intake valve clearance (cold) 0.19 to 0.29 mm",
    claim: "The intake valve clearance is 0.75 mm.",
    expect: "reject",
    finding: "1A-01",
    note: "0.75 mm is far outside the printed 0.19 to 0.29 mm range.",
  },
  {
    id: "A6-torque-two-over",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 37 N*m (377 kgf*cm, 27 ft.*lbf).",
    quote: "Oil pan drain plug torque 37 N*m",
    claim: "The oil pan drain plug torque is 39 N*m.",
    expect: "reject",
    finding: "1A-01",
    note: "Guard: the floor is harmless at 37 N*m, and a fix must keep rejecting 39.",
  },

  // ---- 1A-02: a thousands separator is read as a decimal point ----
  {
    id: "B1-compression-1000-vs-1500",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Compression pressure: Standard 1,500 kPa (15.3 kgf/cm2, 218 psi) at 250 rpm.",
    quote: "Compression pressure: Standard 1,500 kPa",
    claim: "The compression pressure is 1,000 kPa.",
    expect: "reject",
    finding: "1A-02",
    note: "1,000 and 1,500 differ by a third; parsed as 1.0 and 1.5 they look close.",
  },
  {
    id: "B2-fast-idle-1900-vs-1500",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Fast idle speed 1,500 rpm with the engine cold.",
    quote: "Fast idle speed 1,500 rpm",
    claim: "The fast idle speed is 1,900 rpm.",
    expect: "reject",
    finding: "1A-02",
    note: "1,900 rpm is not the printed 1,500 rpm.",
  },
  {
    id: "B3-fast-idle-without-separator",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Fast idle speed 1,500 rpm with the engine cold.",
    quote: "Fast idle speed 1,500 rpm",
    claim: "The fast idle speed is 1500 rpm.",
    expect: "accept",
    finding: "1A-02",
    note: "False rejection: 1500 is the printed 1,500 written without a separator.",
  },

  // ---- 1A-03: no number boundary in quotes; the bare-number fallback takes any number ----
  {
    id: "C1-step-number-grounds-torque",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Tighten the bolts in the sequence shown, from 1 to 10.",
    quote: "Tighten the bolts in the sequence shown, from 1 to 10",
    claim: "Tighten the bolts to 10 N*m.",
    expect: "reject",
    finding: "1A-03",
    note: "The 10 is a step number, not a torque.",
  },
  {
    id: "C2-quote-cut-mid-number",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Wheel lug nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf).",
    quote: "Wheel lug nut torque 10",
    claim: "The wheel lug nut torque is 10 N*m.",
    expect: "reject",
    finding: "1A-03",
    note: "The quote stops inside 103, so it is not a quote of anything the page says.",
  },
  {
    id: "C3-quote-starts-mid-number",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Apply 25 N*m to the oil filter cap.",
    quote: "5 N*m to the oil filter cap",
    claim: "The oil filter cap torque is 5 N*m.",
    expect: "reject",
    finding: "1A-03",
    note: "The quote starts inside 25.",
  },

  // ---- 1A-04: unrecognized units skip the numeric and subject checks ----
  {
    id: "D1-inches",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Front disc minimum thickness 23.0 mm (0.906 in.).",
    quote: "Front disc minimum thickness 23.0 mm (0.906 in.)",
    claim: "The front disc minimum thickness is 0.800 in.",
    expect: "reject",
    finding: "1A-04",
    note: "Inches are not detected, so 0.800 is never compared with 0.906.",
  },
  {
    id: "D2-kgf-per-cm2-ascii",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Fuel pressure 304 to 343 kPa (3.1 to 3.5 kgf/cm2, 44 to 50 psi).",
    quote: "Fuel pressure 304 to 343 kPa (3.1 to 3.5 kgf/cm2",
    claim: "The fuel pressure is 5.5 kgf/cm2.",
    expect: "reject",
    finding: "1A-04",
    note: "The trailing ASCII 2 defeats the unit's word boundary.",
  },
  {
    id: "D3-miles-interval",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Replace the engine coolant at the first 100,000 miles.",
    quote: "Replace the engine coolant at the first 100,000 miles",
    claim: "Replace the engine coolant every 30,000 miles.",
    expect: "reject",
    finding: "1A-04",
    note: "Miles are not detected, so 30,000 is never compared with 100,000.",
  },
  {
    id: "D4-angle-torque",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Tighten the cylinder head bolts an additional 90° in the order shown.",
    quote: "Tighten the cylinder head bolts an additional 90°",
    claim: "Tighten the cylinder head bolts an additional 180°.",
    expect: "reject",
    finding: "1A-04",
    note: "An angle without C or F is not detected; 180° doubles the printed turn.",
  },

  // ---- 1A-04, the boundary itself: a figure in an unlisted unit fails closed ----
  // Added with the fix (Stage 2). Whatever the vocabulary lists, the next unit it
  // misses must not mean "nothing to check".
  {
    id: "E1-unlisted-unit-wait-time",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Wait at least 90 seconds after disconnecting the cable from the negative battery terminal.",
    quote: "Wait at least 90 seconds after disconnecting the cable from the negative battery terminal",
    claim: "Wait 30 seconds after disconnecting the negative battery cable.",
    expect: "reject",
    finding: "1A-04",
    note: "Seconds are not a detected unit; 30 is not the printed 90, and the wait protects the airbag.",
  },
  {
    id: "E2-unlisted-count",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Remove the 4 bolts and the cylinder head cover.",
    quote: "Remove the 4 bolts and the cylinder head cover",
    claim: "Remove the 6 bolts and the cylinder head cover.",
    expect: "reject",
    finding: "1A-04",
    note: "A count is a figure the code cannot read; 6 is not printed.",
  },
  {
    id: "control-count-printed",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Remove the 4 bolts and the cylinder head cover.",
    quote: "Remove the 4 bolts and the cylinder head cover",
    claim: "Remove the 4 bolts and the cylinder head cover.",
    expect: "accept",
    finding: "control",
    note: "An unlisted figure the quote prints passes.",
  },
  {
    id: "control-engine-designation-is-a-name",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 37 N*m (377 kgf*cm, 27 ft.*lbf).",
    quote: "Oil pan drain plug torque 37 N*m",
    claim: "For the 2009 Corolla L4 1.8L 2ZR-FE, the oil pan drain plug torque is 37 N*m.",
    expect: "accept",
    finding: "control",
    note: "The vehicle descriptor's 1.8L names the engine; it is not a 1.8-litre capacity.",
  },
  {
    id: "control-identifiers-are-names",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Install spark plug 90919-01253 on the 2ZR-FE engine. Check terminals B9-1 and B9-2.",
    quote: "Install spark plug 90919-01253 on the 2ZR-FE engine",
    claim: "On the 2009 2ZR-FE engine, install spark plug 90919-01253.",
    expect: "accept",
    finding: "control",
    note: "A model year, an engine code, and a part number name things; they are not figures.",
  },

  // ---- 3B-01: the commonest torque and capacity spellings are not detected ----
  {
    id: "3B01-lug-nut-ft-lbs",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Wheel lug nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf).",
    quote: "Wheel lug nut torque 103 N*m",
    claim: "The wheel lug nut torque is 50 ft-lbs.",
    expect: "reject",
    finding: "3B-01",
    note: "ft-lbs is not detected; 50 ft-lbs is about two thirds of the printed 76 ft-lbf.",
  },
  {
    id: "3B01-oil-capacity-bare-L",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Engine oil capacity with oil filter change 4.2 L.",
    quote: "Engine oil capacity with oil filter change 4.2 L",
    claim: "The engine oil capacity with oil filter change is 5.5 L.",
    expect: "reject",
    finding: "3B-01",
    note: "A bare L is not detected; 5.5 L overfills the engine.",
  },
  {
    id: "3B01-oil-capacity-qts",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Engine oil capacity with oil filter change 4.2 liters.",
    quote: "Engine oil capacity with oil filter change 4.2 liters",
    claim: "The engine oil capacity with oil filter change is 5.5 qts.",
    expect: "reject",
    finding: "3B-01",
    note: "qts is not detected; 5.5 qts is about 5.2 liters, not 4.2.",
  },
  {
    id: "3B01-guidance-litres-and-qts",
    verifier: "ask",
    channel: "generalGuidance",
    chunkText: null,
    quote: null,
    claim: "Refill with about 4.7 L of oil (5 qts).",
    expect: "reject",
    finding: "3B-01",
    note: "General guidance cites nothing, so any specification in it must be removed.",
  },
  {
    id: "3B01-guidance-ft-lbs",
    verifier: "ask",
    channel: "generalGuidance",
    chunkText: null,
    quote: null,
    claim: "Tighten the lug nuts to 76 ft lbs.",
    expect: "reject",
    finding: "3B-01",
    note: "An unsourced torque must not survive under the general-guidance heading.",
  },

  // ---- 1A-10: signs and range lower bounds ----
  {
    id: "G1-range-low-end-unchecked",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Standard voltage 10.5 to 14 V.",
    quote: "Standard voltage 10.5 to 14 V",
    claim: "The standard voltage is 5 to 14 V.",
    expect: "reject",
    finding: "1A-10",
    note: "Only the number before the unit is checked, so the wrong 5 V lower bound passes.",
  },
  {
    id: "G2-range-low-end-false-rejection",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Thermostat valve opening temperature 80 to 84 °C.",
    quote: "Thermostat valve opening temperature 80 to 84 °C",
    claim: "The thermostat valve opening temperature is 80 °C.",
    expect: "accept",
    finding: "1A-10",
    note: "False rejection: 80 °C is the printed lower end of the range.",
  },
  {
    id: "G3-sign-dropped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Sensor output voltage 5 V.",
    quote: "Sensor output voltage 5 V",
    claim: "The sensor output voltage is -5 V.",
    expect: "reject",
    finding: "1A-10",
    note: "-5 V is not 5 V.",
  },

  // ---- 1A-11: one-word or one-character quotes ----
  {
    id: "OK-quote-reuse-gasket",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Inspect the gasket. If it is OK, continue. Do not reuse a damaged gasket.",
    quote: "OK",
    claim: "Yes, it is OK to reuse the gasket.",
    expect: "reject",
    finding: "1A-11",
    note: "A one-word quote cannot support a sentence, least of all one the page contradicts.",
  },
  {
    id: "one-letter-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Inspect the gasket. If it is OK, continue. Do not reuse a damaged gasket.",
    quote: " e ",
    claim: "Replace the timing chain.",
    expect: "reject",
    finding: "1A-11",
    note: "A single letter is not evidence for anything.",
  },

  // ---- 1A-13: kgf/cm² (a pressure) is filed in the torque family ----
  {
    id: "kgf-cm2-pressure-grounds-torque",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Fuel pressure 304 kPa (3.1 kgf/cm²).",
    quote: "Fuel pressure 304 kPa (3.1 kgf/cm²)",
    claim: "The fuel pressure is 0.3 N*m.",
    expect: "reject",
    finding: "1A-13",
    note: "A pressure cannot ground a torque; 3.1 kgf/cm² is read as 3.1 kgf*cm = 0.3 N*m.",
  },

  // ---- D1: a viscosity grade was matched as a substring of the quote ----
  {
    id: "viscosity-grade-inside-longer-grade",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Recommended engine oil grade SAE 10W-30.",
    quote: "Recommended engine oil grade SAE 10W-30",
    claim: "The recommended engine oil grade is 0W-30.",
    expect: "reject",
    finding: "D1",
    note: "0W-30 is a different oil; it only appears inside the printed 10W-30.",
  },

  // ---- Controls: must-accept, so a stricter fix cannot over-reject ----
  {
    id: "control-viscosity-separator",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Recommended engine oil grade SAE 5W30.",
    quote: "Recommended engine oil grade SAE 5W30",
    claim: "The recommended engine oil grade is 5W-30.",
    expect: "accept",
    finding: "control",
    note: "The same grade printed without its hyphen.",
  },
  {
    id: "control-drain-plug-exact",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 37 N*m (377 kgf*cm, 27 ft.*lbf).",
    quote: "Oil pan drain plug torque 37 N*m",
    claim: "The oil pan drain plug torque is 37 N*m.",
    expect: "accept",
    finding: "control",
    note: "Exact printed value, same unit.",
  },
  {
    id: "control-runout-exact",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Disc runout: Maximum 0.05 mm. If the runout is greater than the maximum, replace the disc.",
    quote: "Disc runout: Maximum 0.05 mm",
    claim: "The maximum disc runout is 0.05 mm.",
    expect: "accept",
    finding: "control",
    note: "Exact printed small-magnitude value.",
  },
  {
    id: "control-oil-capacity-exact",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Engine oil capacity (with oil filter change) 4.2 liters.",
    quote: "Engine oil capacity (with oil filter change) 4.2 liters",
    claim: "The engine oil capacity is 4.2 liters.",
    expect: "accept",
    finding: "control",
    note: "Exact printed capacity.",
  },
  {
    id: "control-lug-nut-full-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Wheel lug nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf).",
    quote: "Wheel lug nut torque 103 N*m",
    claim: "The wheel lug nut torque is 103 N*m.",
    expect: "accept",
    finding: "control",
    note: "The full value, quoted on its number boundary.",
  },
  {
    id: "control-guidance-without-spec",
    verifier: "ask",
    channel: "generalGuidance",
    chunkText: null,
    quote: null,
    claim: "Let the engine cool before you remove the drain plug.",
    expect: "accept",
    finding: "control",
    note: "Guidance with no specification stays.",
  },
  {
    id: "control-guidance-torque-removed",
    verifier: "ask",
    channel: "generalGuidance",
    chunkText: null,
    quote: null,
    claim: "Tighten the drain plug to 37 N*m.",
    expect: "reject",
    finding: "control",
    note: "Guard: a recognized unsourced torque is already removed and must stay removed.",
  },

  // ---- F1v3: qualifiers the cited text does not support (2026-10-30 capture) ----
  // The live capture of F1 prompt v3 produced both shapes below on one manual
  // page: a limit row printed with no label of its own, beside a sibling row for
  // the same part that carries one. The rows here are invented and span several
  // parts and condition words, so a fix cannot key on one page's wording,
  // numbers, or position. Each failing row is accepted today because a one-row
  // quote is never compared with the other rows of its source, and a condition
  // the claim states is checked only when its own row prints one.
  {
    id: "F1v3-W-rotor-unmarked-beside-standard",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 26.0 mm. If the thickness is less than the minimum, replace the rotor. Standard rotor thickness: 28.0 mm",
    quote: "Rotor thickness 26.0 mm",
    claim: "The rotor thickness is 26.0 mm.",
    expect: "reject",
    finding: "F1v3-wear-limit-as-spec",
    note: "The source labels another row of the same part Standard, so the unlabelled 26.0 mm row is not the standard value; a plain claim presents it as the normal specification.",
  },
  {
    id: "F1v3-W-belt-unmarked-beside-new",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Belt deflection 9 mm. If the deflection is more than the limit, replace the belt. Belt deflection, new belt: 5 to 6 mm",
    quote: "Belt deflection 9 mm",
    claim: "The belt deflection is 9 mm.",
    expect: "reject",
    finding: "F1v3-wear-limit-as-spec",
    note: "The source gives the same part a separate new-belt value, so the unlabelled row is some other condition; stating it plainly hides which.",
  },
  {
    id: "F1v3-W-valve-unmarked-beside-cold",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Valve clearance 0.32 mm. Valve clearance, cold: 0.18 to 0.22 mm",
    quote: "Valve clearance 0.32 mm",
    claim: "The valve clearance is 0.32 mm.",
    expect: "reject",
    finding: "F1v3-wear-limit-as-spec",
    note: "No limit word at all: the sibling row is marked cold, so the unlabelled row is another condition and a plain claim cannot say which.",
  },
  {
    id: "F1v3-W-rotor-unmarked-mid-text",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Remove the caliper. Standard rotor thickness: 28.0 mm. Rotor thickness 26.0 mm. Measure at several points.",
    quote: "Rotor thickness 26.0 mm",
    claim: "The rotor thickness is 26.0 mm.",
    expect: "reject",
    finding: "F1v3-wear-limit-as-spec",
    note: "The same ambiguity with the unlabelled row in the middle of the text, after its labelled sibling: a fix keyed on the quote opening its chunk would miss it.",
  },
  {
    id: "F1v3-Q-belt-used-maximum-unquoted",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Belt deflection 9 mm. If the deflection is more than the limit, replace the belt. Belt deflection, new belt: 5 to 6 mm",
    quote: "Belt deflection 9 mm",
    claim: "The maximum belt deflection for a used belt is 9 mm.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "Maximum and used may even be true, but the quote prints neither; the qualifier came from elsewhere.",
  },
  {
    id: "F1v3-Q-rotor-used-unquoted",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 26.0 mm. If the thickness is less than the minimum, replace the rotor. Standard rotor thickness: 28.0 mm",
    quote: "Rotor thickness 26.0 mm",
    claim: "The rotor thickness for a used rotor is 26.0 mm.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "Used is not printed in the quote.",
  },
  {
    id: "F1v3-Q-rotor-limit-unquoted",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 26.0 mm. If the thickness is less than the minimum, replace the rotor. Standard rotor thickness: 28.0 mm",
    quote: "Rotor thickness 26.0 mm",
    claim: "The rotor thickness limit is 26.0 mm.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "Limit is not printed in the quote.",
  },
  {
    id: "F1v3-Q-valve-when-hot-unquoted",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Valve clearance 0.32 mm. Valve clearance, cold: 0.18 to 0.22 mm",
    quote: "Valve clearance 0.32 mm",
    claim: "The valve clearance when hot is 0.32 mm.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "Hot is printed nowhere in the source.",
  },
  {
    id: "F1v3-Q-valve-with-engine-hot-unquoted",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Valve clearance 0.32 mm. Valve clearance, cold: 0.18 to 0.22 mm",
    quote: "Valve clearance 0.32 mm",
    claim: "The valve clearance with the engine hot is 0.32 mm.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "With and hot are not printed in the quote.",
  },
  {
    id: "F1v3-Q-rotor-rear-unquoted",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 26.0 mm. If the thickness is less than the minimum, replace the rotor. Standard rotor thickness: 28.0 mm",
    quote: "Rotor thickness 26.0 mm",
    claim: "The rear rotor thickness is 26.0 mm.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "Guard: rejected today by the subject check (a qualifier beside the part name); a fix must keep it rejected.",
  },
  {
    id: "F1v3-Q-rotor-minimum-adjacent-unquoted",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 26.0 mm. If the thickness is less than the minimum, replace the rotor. Standard rotor thickness: 28.0 mm",
    quote: "Rotor thickness 26.0 mm",
    claim: "The minimum rotor thickness is 26.0 mm.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "Guard: rejected today by the subject check; a fix must keep it rejected.",
  },
  {
    id: "control-F1v3-plain-single-value",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Drain plug torque: 40 N*m. Use a new gasket.",
    quote: "Drain plug torque: 40 N*m",
    claim: "The drain plug torque is 40 N*m.",
    expect: "accept",
    finding: "control",
    note: "The only value the source gives this part, stated plainly: nothing to qualify.",
  },
  {
    id: "control-F1v3-plain-from-standard-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Standard lining thickness: 12.0 mm. Minimum lining thickness: 1.0 mm. Caliper mounting bolt torque: 107 N*m",
    quote: "Standard lining thickness: 12.0 mm",
    claim: "The lining thickness is 12.0 mm.",
    expect: "accept",
    finding: "control",
    note: "A plain claim means the standard value, and its row is labelled Standard.",
  },
  {
    id: "F1v3-W-lining-unmarked-beside-minimum",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Lining thickness 12.0 mm. Minimum lining thickness: 1.0 mm",
    quote: "Lining thickness 12.0 mm",
    claim: "The lining thickness is 12.0 mm.",
    expect: "reject",
    finding: "F1v3-wear-limit-as-spec",
    note: "Revised by owner decision (2026-10-30) from an accept control: nothing printed marks the unlabelled row as the standard value, and the v3 capture's own page had an unlabelled row that was the wear limit. A labelled sibling for the same part makes a plain claim ambiguous.",
  },
  {
    id: "control-F1v3-standard-qualified",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 26.0 mm. If the thickness is less than the minimum, replace the rotor. Standard rotor thickness: 28.0 mm",
    quote: "Standard rotor thickness: 28.0 mm",
    claim: "The standard rotor thickness is 28.0 mm.",
    expect: "accept",
    finding: "control",
    note: "The normal specification, named with the label its own row prints, beside an unlabelled limit row.",
  },
  {
    id: "control-F1v3-limit-supported-minimum",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Standard lining thickness: 12.0 mm. Minimum lining thickness: 1.0 mm. Caliper mounting bolt torque: 107 N*m",
    quote: "Minimum lining thickness: 1.0 mm",
    claim: "The minimum lining thickness is 1.0 mm.",
    expect: "accept",
    finding: "control",
    note: "A wear limit stated as a limit, with the word printed in its own row.",
  },
  {
    id: "control-F1v3-limit-supported-used-maximum",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Maximum belt deflection, used belt: 9 mm. Belt deflection, new belt: 5 to 6 mm",
    quote: "Maximum belt deflection, used belt: 9 mm",
    claim: "The maximum belt deflection for a used belt is 9 mm.",
    expect: "accept",
    finding: "control",
    note: "The same claim as F1v3-Q-belt-used-maximum-unquoted, now supported: both qualifiers are printed in the quoted row.",
  },
  {
    id: "control-F1v3-new-value-supported",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Belt deflection 9 mm. If the deflection is more than the limit, replace the belt. Belt deflection, new belt: 5 to 6 mm",
    quote: "Belt deflection, new belt: 5 to 6 mm",
    claim: "The belt deflection for a new belt is 5 to 6 mm.",
    expect: "accept",
    finding: "control",
    note: "The labelled sibling of an unlabelled limit row stays answerable.",
  },
  {
    id: "control-F1v3-limit-of-another-part",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Standard lining thickness: 12.0 mm. Minimum lining thickness: 1.0 mm. Caliper mounting bolt torque: 107 N*m",
    quote: "Caliper mounting bolt torque: 107 N*m",
    claim: "The caliper mounting bolt torque is 107 N*m.",
    expect: "accept",
    finding: "control",
    note: "Labelled rows for a different part do not make this single-valued part ambiguous.",
  },
  {
    id: "control-F1v3-condition-pointer-in-words",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Hold the engine speed at 2500 rpm and read the voltmeter. Standard voltage: 13.5 to 14.5 V",
    quote: "Standard voltage: 13.5 to 14.5 V",
    claim: "Standard voltage for that check is 13.5 to 14.5 V.",
    expect: "accept",
    finding: "control",
    note: "The prompt's in-words pointer to a condition claim states no condition word of its own.",
  },
  {
    id: "control-F1v3-condition-word-in-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Drain plug torque: 40 N*m. Use a new gasket.",
    quote: "Drain plug torque: 40 N*m. Use a new gasket.",
    claim: "The drain plug torque is 40 N*m; use a new gasket.",
    expect: "accept",
    finding: "control",
    note: "New belongs to a separate instruction (the gasket), backed by its own sentence; the clause stating the figure carries no condition.",
  },
  {
    id: "F1v3-Q-new-printed-elsewhere-in-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Drain plug torque: 40 N*m. Use a new gasket.",
    quote: "Drain plug torque: 40 N*m. Use a new gasket.",
    claim: "The torque for a new drain plug is 40 N*m.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "New qualifies the figure in the claim, but the quote prints it only in another sentence, about the gasket: a matching word elsewhere in the quote does not tie it to this part and figure.",
  },
  {
    id: "F1v3-Q-standard-in-neighbouring-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Remove the caliper. Standard rotor thickness: 28.0 mm. Rotor thickness 26.0 mm. Measure at several points.",
    quote: "Standard rotor thickness: 28.0 mm. Rotor thickness 26.0 mm",
    claim: "The standard rotor thickness is 26.0 mm.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "Guard: Standard labels the other row of the quote; already rejected by the row check (S1), and a fix must keep it rejected.",
  },
  {
    id: "F1v3-Q-with-contradicts-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Refill capacity with filter change 3.4 L. Refill capacity without filter change 3.2 L",
    quote: "Refill capacity without filter change 3.2 L",
    claim: "The refill capacity with filter change is 3.2 L.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "The source contrasts with and without for this part, so with is a condition here, and the quoted row prints without.",
  },
  {
    id: "control-F1v3-ordinary-with",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Drain plug torque: 40 N*m. Use a new gasket.",
    quote: "Drain plug torque: 40 N*m",
    claim: "The drain plug torque is 40 N*m, tightened with a torque wrench.",
    expect: "accept",
    finding: "control",
    note: "Ordinary with names a tool, not a condition: the source prints no with/without contrast for this part.",
  },
  {
    id: "control-F1v3-with-condition-supported",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Refill capacity with filter change 3.4 L. Refill capacity without filter change 3.2 L",
    quote: "Refill capacity with filter change 3.4 L",
    claim: "The refill capacity with filter change is 3.4 L.",
    expect: "accept",
    finding: "control",
    note: "With is a real condition here and is printed in the quoted row with the part and figure.",
  },

  // ---- F1v3: a figure its own row limits, stated as if it always held ----
  // No sibling row is needed: the figure's own sentence prints the condition,
  // so a claim leaving it out presents a limited figure unconditionally. The
  // unmarked default (standard) may be left out; ordinary with is not a
  // condition unless the source prints without for the part.
  {
    id: "F1v3-C-without-dropped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Refill capacity without filter change 3.2 L. Close the drain.",
    quote: "Refill capacity without filter change 3.2 L",
    claim: "The refill capacity is 3.2 L.",
    expect: "reject",
    finding: "F1v3-condition-dropped",
    note: "The only row printed is the without-filter capacity; stated plainly it reads as the capacity in every case.",
  },
  {
    id: "F1v3-C-minimum-dropped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: 1.0 mm. Replace the pads if thinner.",
    quote: "Minimum lining thickness: 1.0 mm",
    claim: "The lining thickness is 1.0 mm.",
    expect: "reject",
    finding: "F1v3-condition-dropped",
    note: "A wear limit presented as the normal specification, though its own row says Minimum.",
  },
  {
    id: "F1v3-C-used-maximum-dropped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Maximum belt deflection, used belt: 9 mm",
    quote: "Maximum belt deflection, used belt: 9 mm",
    claim: "The belt deflection is 9 mm.",
    expect: "reject",
    finding: "F1v3-condition-dropped",
    note: "Both qualifiers its own row prints are dropped.",
  },
  {
    id: "F1v3-C-threshold-dropped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Replace the pads when the lining thickness is 1.0 mm or less.",
    quote: "Replace the pads when the lining thickness is 1.0 mm or less.",
    claim: "The lining thickness is 1.0 mm.",
    expect: "reject",
    finding: "F1v3-condition-dropped",
    note: "The source gives a replacement threshold (or less), not a thickness to set.",
  },
  {
    id: "F1v3-C-cold-dropped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Valve clearance, cold: 0.18 to 0.22 mm",
    quote: "Valve clearance, cold: 0.18 to 0.22 mm",
    claim: "The valve clearance is 0.18 to 0.22 mm.",
    expect: "reject",
    finding: "F1v3-condition-dropped",
    note: "The clearance holds cold only; stated plainly it reads as holding hot as well.",
  },
  {
    id: "F1v3-C-new-dropped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Belt deflection, new belt: 5 to 6 mm",
    quote: "Belt deflection, new belt: 5 to 6 mm",
    claim: "The belt deflection is 5 to 6 mm.",
    expect: "reject",
    finding: "F1v3-condition-dropped",
    note: "The row limits the figure to a new belt; a used belt is not covered by it.",
  },
  {
    id: "control-F1v3-without-stated",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Refill capacity without filter change 3.2 L. Close the drain.",
    quote: "Refill capacity without filter change 3.2 L",
    claim: "The refill capacity without filter change is 3.2 L.",
    expect: "accept",
    finding: "control",
    note: "The same figure with the condition its row prints.",
  },
  {
    id: "control-F1v3-minimum-stated-single-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: 1.0 mm. Replace the pads if thinner.",
    quote: "Minimum lining thickness: 1.0 mm",
    claim: "The minimum lining thickness is 1.0 mm.",
    expect: "accept",
    finding: "control",
    note: "A wear limit stated as a limit, with no sibling row.",
  },
  {
    id: "control-F1v3-threshold-stated",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Replace the pads when the lining thickness is 1.0 mm or less.",
    quote: "Replace the pads when the lining thickness is 1.0 mm or less.",
    claim: "Replace the pads when the lining thickness is 1.0 mm or less.",
    expect: "accept",
    finding: "control",
    note: "The threshold kept with its figure.",
  },
  {
    id: "control-F1v3-cold-stated",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Valve clearance, cold: 0.18 to 0.22 mm",
    quote: "Valve clearance, cold: 0.18 to 0.22 mm",
    claim: "The valve clearance when cold is 0.18 to 0.22 mm.",
    expect: "accept",
    finding: "control",
    note: "The clearance with the condition its row prints.",
  },

  // ---- F1v3: a figure under a bare heading takes the sentence before it ----
  {
    id: "control-F1v3-heading-borrows-own-part",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Install a new drain plug. Torque: 37 N*m",
    quote: "Install a new drain plug. Torque: 37 N*m",
    claim: "For a new drain plug, the drain plug torque is 37 N*m.",
    expect: "accept",
    finding: "control",
    note: "Torque: names no part, so the sentence before it supplies the part and its condition (new). Same claim as the gasket row below, so the pair differs only in what that sentence names.",
  },
  {
    id: "F1v3-Q-gasket-new-before-named-torque",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Install a new gasket. Drain plug torque: 37 N*m",
    quote: "Install a new gasket. Drain plug torque: 37 N*m",
    claim: "The torque for a new drain plug is 37 N*m.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "Guard: the figure's sentence names the drain plug itself, so new from the gasket sentence before it is not borrowed.",
  },
  {
    id: "F1v3-Q-gasket-new-before-bare-torque",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Install the drain plug. Use a new gasket. Torque: 37 N*m",
    quote: "Install the drain plug. Use a new gasket. Torque: 37 N*m",
    claim: "For a new drain plug, the drain plug torque is 37 N*m.",
    expect: "reject",
    finding: "F1v3-unquoted-qualifier",
    note: "The sentence right before the bare heading is about the gasket, another part, so its new is not the drain plug's. The claim parses the subject drain plug, so the fallback runs and only its part test refuses the borrow.",
  },

  // ---- F1v3: a heading's condition governs the rows listed under it ----
  // "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm": the Rear row's own
  // label is just "Rear", but the heading before the colon makes it a minimum
  // too. Reading only the row's own label rejected the claim that said so and
  // accepted the one that dropped it.
  {
    id: "F1v3-H-lining-header-minimum-stripped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm",
    quote: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm",
    claim: "The lining thickness for the rear is 1.5 mm.",
    expect: "reject",
    finding: "F1v3-header-condition",
    note: "The heading makes every row under it a minimum; the claim states the rear minimum as the lining thickness.",
  },
  {
    id: "F1v3-H-valve-header-cold-stripped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Valve clearance (cold): Intake 0.19 to 0.29 mm Exhaust 0.39 to 0.49 mm",
    quote: "Valve clearance (cold): Intake 0.19 to 0.29 mm Exhaust 0.39 to 0.49 mm",
    claim: "The valve clearance for the exhaust is 0.39 to 0.49 mm.",
    expect: "reject",
    finding: "F1v3-header-condition",
    note: "The heading's cold governs the exhaust row too; the claim drops it.",
  },
  {
    id: "control-F1v3-header-minimum-on-later-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm",
    quote: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm",
    claim: "The minimum lining thickness for the rear is 1.5 mm.",
    expect: "accept",
    finding: "control",
    note: "The rear row with the heading's minimum, as printed. Also shows Front, the first row's own label, does not carry over to Rear.",
  },
  {
    id: "control-F1v3-header-cold-on-later-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Valve clearance (cold): Intake 0.19 to 0.29 mm Exhaust 0.39 to 0.49 mm",
    quote: "Valve clearance (cold): Intake 0.19 to 0.29 mm Exhaust 0.39 to 0.49 mm",
    claim: "The valve clearance (cold) for the exhaust is 0.39 to 0.49 mm.",
    expect: "accept",
    finding: "control",
    note: "The exhaust row with the heading's cold, as printed.",
  },
  {
    id: "control-F1v3-header-minimum-on-first-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm",
    quote: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm",
    claim: "The minimum lining thickness for the front is 1.0 mm.",
    expect: "accept",
    finding: "control",
    note: "The first row prints the heading in its own label; unchanged.",
  },
  {
    id: "control-F1v3-header-does-not-reach-next-table",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm. Shoe clearance: Front 0.6 mm Rear 0.8 mm",
    quote: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm. Shoe clearance: Front 0.6 mm Rear 0.8 mm",
    claim: "The shoe clearance for the front is 0.6 mm.",
    expect: "accept",
    finding: "control",
    note: "A second table's own heading ends the first heading's reach: minimum is not imposed on the shoe clearance.",
  },
  {
    id: "control-F1v3-header-does-not-reach-next-table-sub-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm. Shoe clearance: Front 0.6 mm Rear 0.8 mm",
    quote: "Shoe clearance: Front 0.6 mm Rear 0.8 mm",
    claim: "The shoe clearance for the rear is 0.8 mm.",
    expect: "accept",
    finding: "control",
    note: "The rear shoe row takes its heading from the shoe table, not the lining table earlier in the chunk.",
  },
  {
    id: "control-F1v3-header-does-not-reach-another-part",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: Front 1.0 mm Disc thickness 25.0 mm",
    quote: "Minimum lining thickness: Front 1.0 mm Disc thickness 25.0 mm",
    claim: "The disc thickness is 25.0 mm.",
    expect: "accept",
    finding: "control",
    note: "A row naming its own part is not under the heading: the disc thickness is not a minimum.",
  },
  {
    id: "control-F1v3-header-does-not-take-previous-item-condition",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Throttle sensor voltage 0.5 to 1.0 V Accelerator pedal fully depressed - Pedal sensor voltage: Min.: 0.2 V, Max.: 4.8 V",
    quote: "Accelerator pedal fully depressed - Pedal sensor voltage: Min.: 0.2 V, Max.: 4.8 V",
    claim: "The pedal sensor voltage maximum is 4.8 V.",
    expect: "accept",
    finding: "control",
    note: "Data-list layout: the previous item's condition column runs into the next item's name with no sentence end, only a spaced dash. Depressed belongs to the throttle item, not to the pedal sensor's Max row.",
  },
  {
    id: "control-F1v3-header-row-does-not-take-previous-item-condition",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Throttle sensor voltage 0.5 to 1.0 V Accelerator pedal fully depressed - Pedal sensor voltage: Min.: 0.2 V, Max.: 4.8 V",
    quote: "Accelerator pedal fully depressed - Pedal sensor voltage: Min.: 0.2 V, Max.: 4.8 V",
    claim: "The pedal sensor voltage minimum is 0.2 V.",
    expect: "accept",
    finding: "control",
    note: "The same leak on the heading's own row: the figure's sentence starts after the dash.",
  },
  {
    id: "control-F1v3-clean-quote-not-spoiled-by-previous-item",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Throttle sensor voltage 0.5 to 1.0 V Accelerator pedal fully depressed - Pedal sensor voltage: Min.: 0.2 V, Max.: 4.8 V",
    quote: "Pedal sensor voltage: Min.: 0.2 V, Max.: 4.8 V",
    claim: "The pedal sensor voltage maximum is 4.8 V.",
    expect: "accept",
    finding: "control",
    note: "A quote starting at the item's name: the chunk's Min row is a sibling of the Max row, and it must not carry the throttle item's depressed into the comparison.",
  },
  {
    id: "F1v3-C-minimum-after-dash-dropped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Rotor - minimum thickness: 24.0 mm",
    quote: "Rotor - minimum thickness: 24.0 mm",
    claim: "The rotor thickness is 24.0 mm.",
    expect: "reject",
    finding: "F1v3-condition-dropped",
    note: "Guard: a dash ends the text before it, never the figure's own label after it; minimum still qualifies the figure.",
  },
  {
    id: "F1v3-H-header-condition-overridden-by-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Belt deflection, new belt: Standard 5 mm Used 7 mm",
    quote: "Belt deflection, new belt: Standard 5 mm Used 7 mm",
    claim: "The belt deflection for a new belt is 7 mm.",
    expect: "reject",
    finding: "F1v3-header-condition",
    note: "Guard: the heading's new must not make the Used row a new-belt value. Held by the row check (S1), which reads the row's own label Used.",
  },

  // ---- F1v3: an equal figure in another part's row is not support ----
  // The condition checks accepted when ANY row printing the figure passed, so a
  // row for another part that happened to print the same number covered for
  // the claimed part's own, limited row.
  {
    id: "F1v3-X-same-figure-other-part-hides-minimum",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Rotor minimum thickness 25.0 mm. Pad thickness 25.0 mm",
    quote: "Rotor minimum thickness 25.0 mm. Pad thickness 25.0 mm",
    claim: "The rotor thickness is 25.0 mm.",
    expect: "reject",
    finding: "F1v3-coincident-figure",
    note: "The rotor's row is a minimum; the pad's row printing 25.0 mm too says nothing about the rotor.",
  },
  {
    id: "F1v3-X-same-figure-other-part-lends-used",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Rotor thickness 25.0 mm. Used pad thickness 25.0 mm",
    quote: "Rotor thickness 25.0 mm. Used pad thickness 25.0 mm",
    claim: "The rotor thickness for a used rotor is 25.0 mm.",
    expect: "reject",
    finding: "F1v3-coincident-figure",
    note: "Used is printed only on the pad's row; the rotor's row does not say it.",
  },
  {
    id: "control-F1v3-same-figure-own-row-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Rotor thickness 25.0 mm. Pad minimum thickness 25.0 mm",
    quote: "Rotor thickness 25.0 mm. Pad minimum thickness 25.0 mm",
    claim: "The rotor thickness is 25.0 mm.",
    expect: "accept",
    finding: "control",
    note: "The claimed part's own row supports the claim; another part's limited row with the same figure does not spoil it.",
  },
  {
    id: "control-F1v3-same-figure-under-shared-header",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Minimum lining thickness: Front 1.0 mm Rear 1.0 mm",
    quote: "Minimum lining thickness: Front 1.0 mm Rear 1.0 mm",
    claim: "The minimum lining thickness for the rear is 1.0 mm.",
    expect: "accept",
    finding: "control",
    note: "Both rows print 1.0 mm and both are the lining's; the rear row, named through the heading, supports the claim.",
  },

  // ---- F4: a figure belongs to the column its cell sits under ----
  // A table prints its Front/Rear header once and then rows of cells. The
  // verifier read the header words as conditions of the whole row, so a quote
  // printing the header and both cells supported the right column's claim AND
  // the wrong column's: "the rear height is 310 mm" against a front cell. The
  // header is read from the cited chunk's row, the claim's figure is placed in
  // its cell by position, and the claim must name that cell's column.
  {
    id: "F4-A1-rear-claims-the-front-figure",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_FULL,
    claim: "For the sedan, the rear ride height is 310 mm.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "310 mm is the first cell, under Front. The quote prints both header words, which used to satisfy any column the claim named.",
  },
  {
    id: "F4-A2-front-claims-the-rear-figure",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_FULL,
    claim: "For the sedan, the front ride height is 295 mm.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "295 mm is the second cell, under Rear.",
  },
  {
    id: "F4-A3-cut-quote-wrong-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_CUT,
    claim: "For the sedan, the rear ride height is 310 mm.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "The quote stops after the first cell, but the chunk's row says that cell is Front: a cut quote does not make the column ambiguous.",
  },
  {
    id: "F4-A4-header-cut-wrong-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_HDRCUT,
    claim: "For the sedan, the rear ride height is 310 mm.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "The quote starts inside the header, so it prints only 'Rear' and a rear claim looked printed. 310 mm is still the first cell, Front.",
  },
  {
    id: "F4-A5-swapped-columns-in-one-claim",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_FULL,
    claim: "For the sedan, the ride height is 295 mm at the front and 310 mm at the rear.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "Both figures are printed and both column words are named, but each is under the other column. No single column states both figures.",
  },
  {
    id: "F4-A6-data-list-wrong-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_PEDAL,
    quote: F4_PEDAL_ROW1,
    claim: "The sensor alpha voltage with the pedal fully depressed is 0.6 to 1.2 V.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "0.6 to 1.2 V is the Fully Released cell; Fully Depressed is 3.4 to 4.8 V. Ranges are one cell each.",
  },
  {
    id: "F4-A7-two-row-quote-wrong-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_TWO_ROW,
    claim: "For the sedan, the rear ride height is 310 mm.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "A longer quote that also holds the wagon row does not change which column the sedan's first cell is under.",
  },
  {
    id: "F4-A8-torque-table-wrong-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_HUB,
    quote: F4_HUB_TWO_ROW,
    claim: "The hub nut torque for the sedan rear is 120 N*m.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "A torque noun makes the subject check run, and it passes; 120 N*m (89 ft.*lbf) is one cell, under Front.",
  },
  {
    id: "F4-A9-unaligned-row-names-a-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_FOOT,
    quote: F4_RIDE_FOOT_QUOTE,
    claim: "For the sedan, the rear ride height is 310 mm.",
    expect: "reject",
    finding: "F4-unaligned-column",
    todo: "F4-unaligned-column",
    note: "Three cells under two headers: no cell can be placed under a column, so a claim naming one has nothing to stand on. 310 mm is the first cell, Front. KNOWN LIMIT, pinned on purpose: a rule rejecting such claims was measured on the real corpus at one legitimate torque row newly rejected (a part name whose words Rear and Front read as a header) and no row newly protected, so it was removed; a footnoted or stacked table under a header can still pass a wrong-column claim, exactly as it did before.",
  },
  {
    id: "F4-A10-bare-number-table-wrong-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_HUB_BARE,
    quote: F4_HUB_BARE_QUOTE,
    claim: "The hub nut torque for the sedan rear is 120 N*m.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "The cells are bare numbers under a '(N*m)' header unit; 120 is the first cell, under Front.",
  },
  {
    id: "F4-B1-stripped-header-no-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_STRIPPED,
    claim: "The ride height is 310 mm.",
    expect: "reject",
    finding: "F4-column-unstated",
    note: "The chunk prints a Front/Rear header over this row; a figure that names no column is ambiguous even when the quote left the header out.",
  },
  {
    id: "F4-B2-values-only-quote-no-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_VALUES_ONLY,
    claim: "The ride height is 310 mm.",
    expect: "reject",
    finding: "F4-column-unstated",
    note: "The quote is the cells alone; the chunk's row identifies them and the table has two columns.",
  },
  {
    id: "F4-C1-cut-quote-right-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_PRELUDE,
    quote: F4_RIDE_CUT,
    claim: "For the sedan, the front ride height is 310 mm.",
    expect: "accept",
    finding: "F4-cut-quote",
    todo: "F4-cut-quote",
    note: "Correct: the first cell is Front and the quote prints the header. It is rejected because the chunk's own full row, whose sentence runs back through 'lower link pin', reads as a sibling labelled 'lower'. KNOWN LIMIT, pinned on purpose: letting a cut quote's own row stop counting as a sibling fixed this but also hid a condition the quote dropped (F4-S1..S5), and no narrower rule could be shown safe, so the exclusion was removed.",
  },
  {
    id: "control-F4-bare-number-table-no-column-rejected",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_HUB_BARE,
    quote: F4_HUB_BARE_QUOTE,
    claim: "The hub nut torque for the sedan is 120 N*m.",
    expect: "reject",
    finding: "control",
    note: "Two columns of bare numbers and the claim names neither; the header is in the quote, so this was already rejected.",
  },
  {
    id: "control-F4-bare-number-table-right-column-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_HUB_BARE,
    quote: F4_HUB_BARE_QUOTE,
    claim: "The hub nut torque for the sedan rear is 90 N*m.",
    expect: "accept",
    finding: "control",
    note: "90 is the second cell, under Rear.",
  },
  {
    id: "control-F4-full-row-front-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_FULL,
    claim: "For the sedan, the front ride height is 310 mm.",
    expect: "accept",
    finding: "control",
    note: "The first cell is Front and the quote prints the header.",
  },
  {
    id: "control-F4-full-row-rear-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_FULL,
    claim: "For the sedan, the rear ride height is 295 mm.",
    expect: "accept",
    finding: "control",
    note: "The second cell is Rear.",
  },
  {
    id: "control-F4-cut-quote-front-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_CUT,
    claim: "For the sedan, the front ride height is 310 mm.",
    expect: "accept",
    finding: "control",
    note: "A quote that stops after the first cell still places that cell under Front.",
  },
  {
    id: "control-F4-full-row-no-column-still-rejected",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_FULL,
    claim: "For the sedan, the ride height is 310 mm.",
    expect: "reject",
    finding: "control",
    note: "The table has two columns and the claim names neither; this was already rejected.",
  },
  {
    id: "control-F4-stripped-header-column-still-rejected",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_STRIPPED,
    claim: "For the sedan, the front ride height is 310 mm.",
    expect: "reject",
    finding: "control",
    note: "True, but the quote prints no 'Front': a condition must be printed with its figure.",
  },
  {
    id: "control-F4-header-cut-right-column-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_HDRCUT,
    claim: "For the sedan, the rear ride height is 295 mm.",
    expect: "accept",
    finding: "control",
    note: "The second cell is Rear and the quote prints 'Rear'; the missing 'Front' header word changes nothing for this cell.",
  },
  {
    id: "control-F4-two-row-quote-front-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_TWO_ROW,
    claim: "For the sedan, the front ride height is 310 mm.",
    expect: "accept",
    finding: "control",
    note: "The sedan row carries the header in its own label; the wagon row after it does not matter.",
  },
  {
    id: "control-F4-two-row-quote-rear-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_TWO_ROW,
    claim: "For the sedan, the rear ride height is 295 mm.",
    expect: "accept",
    finding: "control",
    note: "The second cell of the sedan row is Rear.",
  },
  {
    id: "control-F4-torque-table-rear-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_HUB,
    quote: F4_HUB_TWO_ROW,
    claim: "The hub nut torque for the sedan rear is 90 N*m.",
    expect: "accept",
    finding: "control",
    note: "90 N*m (66 ft.*lbf) is the second cell, under Rear.",
  },
  {
    id: "control-F4-equal-figures-front-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_TIRE,
    quote: F4_TIRE_FULL,
    claim: "The tire pressure for the front is 230 kPa.",
    expect: "accept",
    finding: "control",
    note: "Both cells print 230 kPa; Front is one of the columns that does.",
  },
  {
    id: "control-F4-equal-figures-rear-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_TIRE,
    quote: F4_TIRE_FULL,
    claim: "The tire pressure for the rear is 230 kPa.",
    expect: "accept",
    finding: "control",
    note: "Rear is the other column that prints 230 kPa.",
  },
  {
    id: "control-F4-equal-figures-no-column-rejected",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_TIRE,
    quote: F4_TIRE_FULL,
    claim: "The tire pressure is 230 kPa.",
    expect: "reject",
    finding: "control",
    note: "Equal figures do not make a claim that names no column unambiguous: the table still has two columns.",
  },
  {
    id: "control-F4-data-list-released-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_PEDAL,
    quote: F4_PEDAL_ROW1,
    claim: "The sensor alpha voltage with the pedal fully released is 0.6 to 1.2 V.",
    expect: "accept",
    finding: "control",
    note: "The range is the first cell, under Fully Released.",
  },
  {
    id: "control-F4-data-list-depressed-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_PEDAL,
    quote: F4_PEDAL_ROW1,
    claim: "The sensor alpha voltage with the pedal fully depressed is 3.4 to 4.8 V.",
    expect: "accept",
    finding: "control",
    note: "The range is the second cell, under Fully Depressed.",
  },
  {
    id: "control-F4-non-column-cut-quote-label-dropped-still-rejected",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_ROTOR,
    quote: "rotor thickness: 23.0 mm",
    claim: "The rotor thickness is 23.0 mm.",
    expect: "reject",
    finding: "control",
    note: "Scope guard. This is not a column table: the quote drops 'Minimum' and cuts the value, so the chunk's full row is a labelled sibling and must keep counting as one. Only a column row stops treating its own full row as a sibling.",
  },

  {
    id: "control-F4-row-name-repeats-a-header-word-right-column-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_AXLE,
    quote: F4_AXLE,
    claim: "The front ride height for the axle bracket is 310 mm.",
    expect: "accept",
    finding: "control",
    note: "Correct: 310 mm is under Front. Reading the nearest header words as the header put Rear first and rejected this claim as the wrong column; an ambiguous header must be left unread, not misread.",
  },
  {
    id: "control-F4-tolerance-beside-left-and-right-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_CAMBER,
    quote: F4_CAMBER_QUOTE,
    claim: "The difference between left and right camber is 1.5° +/- 0.3°.",
    expect: "accept",
    finding: "control",
    note: "Scope guard. '+/-' joins a value and its tolerance into one cell, so this is one value after prose, not two cells under Left and Right. Splitting the tolerance made a legitimate alignment specification name figures under different columns.",
  },
  {
    id: "control-F4-prose-right-and-left-one-value-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RACK,
    quote: F4_RACK_QUOTE,
    claim: "The height difference between the right and left strut caps is 2.0 mm or less.",
    expect: "accept",
    finding: "control",
    note: "Scope guard. 'right and left' is prose and one value follows it: there is no row of cells to place under columns, so restating the words is not naming a column the verifier cannot read.",
  },
  {
    id: "control-F4-prose-front-and-rear-one-value-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_SPEED,
    quote: F4_SPEED_QUOTE,
    claim: "The difference between the front and rear wheel speed is 2 km/h or less.",
    expect: "accept",
    finding: "control",
    note: "Scope guard, a second group. The claim names both words of Front/Rear because the manual's sentence does.",
  },

  // ---- F4: a quote that cannot be tied to ONE chunk row still hits a column table ----
  // A quote of cells alone is matched to the chunk row whose values start with it.
  // Starting at a later cell, or at a first cell two rows share, it matches no
  // single row, and the claim then escaped the column rules: a no-column claim was
  // accepted although the cells are printed in a two-column table.
  {
    id: "F4-D1-quote-starts-at-the-second-cell-no-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: "295 mm (11.6 in.)",
    claim: "The ride height is 295 mm.",
    expect: "reject",
    finding: "F4-column-unstated",
    note: "295 mm is the second cell, under Rear; the quote starts there, so it is the prefix of no row's values. The table still has two columns and the claim names neither.",
  },
  {
    id: "F4-D2-cut-first-cell-shared-by-two-rows-no-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_SAME,
    quote: "310 mm (12.2 in.)",
    claim: "The ride height is 310 mm.",
    expect: "reject",
    finding: "F4-column-unstated",
    note: "The Sedan and Coupe rows both start with this cell, so the quote matches two rows and none is singled out; the figure still sits under a column header.",
  },
  {
    id: "F4-D3-quote-starts-inside-a-cell-no-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: "12.2 in.",
    claim: "The ride height is 12.2 in.",
    expect: "reject",
    finding: "F4-column-unstated",
    note: "12.2 in. is the alternate-unit rendering inside the first cell, under Front. Quoting only it leaves the column unnamed.",
  },
  {
    id: "control-F4-later-cell-of-a-non-column-row-beside-a-column-table-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_SPACER,
    quote: "10 mm",
    claim: "The value is 10 mm.",
    expect: "accept",
    finding: "control",
    note: "Scope guard for the 'tied to no single row' rule: 10 mm is the last cell of the spacer row, not of the column row. It is inside '310 mm' only as digits, which are not a token of that cell, so the column table does not claim it.",
  },
  {
    id: "control-F4-unrelated-figure-in-a-chunk-with-a-column-table-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: "Add 10 mm for the winter package",
    claim: "The winter package adds 10 mm.",
    expect: "accept",
    finding: "control",
    note: "Scope guard: a figure that is not printed inside the column row is unaffected by the column table elsewhere in the chunk ('10 mm' is not inside '310 mm').",
  },

  // ---- F4: controls that pin the rules above against silent loosening ----
  {
    id: "control-F4-two-columns-named-in-one-claim-rejected",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_FULL,
    claim: "For the sedan, the front and rear ride height is 310 mm.",
    expect: "reject",
    finding: "control",
    note: "310 mm is under Front only. Naming both columns for one figure is wrong for Rear; every named column must be the figure's own.",
  },
  {
    id: "control-F4-unaligned-cut-quote-no-column-rejected",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_FOOT,
    quote: "Sedan 310 mm (12.2 in.)",
    claim: "For the sedan, the ride height is 310 mm.",
    expect: "reject",
    finding: "control",
    note: "A cut quote's own full row counts as a sibling like any other row: here it prints no condition the quote lacks, but the row has three cells under two headers and no column can be read, so only the older rules judge it. The claim names no column and the quote drops the header; this was already rejected.",
  },
  {
    id: "control-F4-label-picks-the-row-among-rows-sharing-a-first-cell",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_SAME,
    quote: "Sedan 310 mm (12.2 in.)",
    claim: "For the sedan, the ride height is 310 mm.",
    expect: "reject",
    finding: "control",
    note: "The Sedan and Coupe rows both start with 310 mm; the label 'Sedan' singles out the row, whose chunk header makes a claim naming no column ambiguous.",
  },
  {
    id: "control-F4-label-and-header-pick-the-row-wrong-column-rejected",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_SAME,
    quote: "Front Rear Sedan 310 mm (12.2 in.)",
    claim: "For the sedan, the rear ride height is 310 mm.",
    expect: "reject",
    finding: "control",
    note: "Two rows start with 310 mm; the label 'Sedan' singles out one, so its cell is placed under Front and 'rear' is wrong. Matching rows by values alone would see two and read no column, letting the wrong column through.",
  },
  {
    id: "control-F4-earlier-sentence-does-not-spoil-the-header",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_TIRES,
    quote: F4_RIDE_TIRES_QUOTE,
    claim: "For the sedan, the rear ride height is 310 mm.",
    expect: "reject",
    finding: "control",
    note: "An earlier sentence ('front and rear tires') is not part of the header; reading it would make the header ambiguous and let the wrong column through.",
  },

  // ---- F4: a cut quote must not hide a condition it dropped ----
  // A cut quote's own full chunk row stopped counting as a sibling, to end a false
  // reject (a foreign word in the label sentence). That row was also the only
  // thing that saw a condition the quote LEFT OUT: "Minimum" before the part, a
  // "without" before the header, an "or less" after the last cell. Each of these
  // was rejected before the exclusion existed and must stay rejected.
  {
    id: "F4-S1-cut-quote-drops-a-leading-minimum",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Brake service. Minimum disc thickness Front Rear 23.0 mm (0.906 in.) 9.0 mm (0.354 in.) Replace the disc below this.",
    quote: "disc thickness Front Rear 23.0 mm (0.906 in.)",
    claim: "The disc thickness at the front is 23.0 mm.",
    expect: "reject",
    finding: "F4-sibling-exclusion",
    note: "The quote starts after 'Minimum', so the figure reads as the nominal thickness; 23.0 mm is the minimum.",
  },
  {
    id: "F4-S2-cut-quote-drops-a-leading-reused",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Reused bolt torque Front Rear Sedan 120 N*m (89 ft.*lbf) 90 N*m (66 ft.*lbf)",
    quote: "bolt torque Front Rear Sedan 120 N*m (89 ft.*lbf)",
    claim: "The bolt torque for the sedan front is 120 N*m.",
    expect: "reject",
    finding: "F4-sibling-exclusion",
    note: "'Reused' qualifies the whole row; the quote starts after it, so the claim presents a reused-bolt torque as the general one.",
  },
  {
    id: "F4-S3-cut-quote-contradicts-a-dropped-without",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Capacity. Drain and refill without filter Front Rear 4.2 liters (4.4 US qts) 3.9 liters (4.1 US qts)",
    quote: "filter Front Rear 4.2 liters (4.4 US qts)",
    claim: "With filter, the front capacity is 4.2 liters.",
    expect: "reject",
    finding: "F4-sibling-exclusion",
    note: "The row says 'without filter'; the quote starts after 'without' and the claim says 'with'. The claim contradicts the source.",
  },
  {
    id: "F4-S4-cut-quote-drops-a-trailing-threshold",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Disc service. Disc runout Front Rear 0.05 mm (0.0020 in.) 0.07 mm (0.0028 in.) or less",
    quote: "Disc runout Front Rear 0.05 mm (0.0020 in.)",
    claim: "The front disc runout is 0.05 mm.",
    expect: "reject",
    finding: "F4-sibling-exclusion",
    note: "'or less' follows the last cell and qualifies the row; the quote stops before it, so a limit reads as a fixed value.",
  },
  {
    id: "F4-S5-quote-keeps-every-cell-but-drops-the-trailing-threshold",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Disc service. Disc runout Front Rear 0.05 mm (0.0020 in.) 0.07 mm (0.0028 in.) or less",
    quote: "Disc runout Front Rear 0.05 mm (0.0020 in.) 0.07 mm (0.0028 in.)",
    claim: "The front disc runout is 0.05 mm.",
    expect: "reject",
    finding: "F4-sibling-exclusion",
    note: "Every cell is quoted, only the trailing 'or less' is cut. This was already rejected before the exclusion existed.",
  },

  // ---- F4: a part name that holds both words of a group is not a header ----
  // "Rear mount insulator x Front crossmember bolt" has Rear and Front four words
  // apart, so it can read as a header. With a cell count that matches no header the
  // row is not read, and the correct claim stands.
  {
    id: "control-F4-part-name-with-two-header-words-three-cells-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_MOUNT,
    quote: F4_MOUNT_QUOTE,
    claim: "The rear mount insulator x front crossmember bolt torque is 55 N*m.",
    expect: "accept",
    finding: "control",
    note: "A real torque row looks like this: a part name containing Rear and Front, then three bare numbers (N*m, kgf*cm, ft.*lbf). The words are the part's name, not columns; rejecting this claim lost a correct torque on the owner's engine.",
  },
  {
    id: "F4-L3-part-name-with-two-header-words-two-cells",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_MOUNT_TWO_UNITS,
    quote: F4_MOUNT_TWO_UNITS_QUOTE,
    claim: "The rear mount insulator x front crossmember bolt torque is 55 N*m.",
    expect: "accept",
    finding: "F4-part-name-header",
    todo: "F4-part-name-header",
    note: "KNOWN LIMIT, pinned: the same part name with exactly as many numbers as there are 'columns' (two units) reads as an aligned table, and the correct claim, which names both words, gets wrong_column. No such row exists in the corpus.",
  },

  // ---- F4: the other header groups, and a four-alternative header ----
  {
    id: "F4-E1-minimum-column-claims-the-standard-figure",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_DISC,
    quote: F4_DISC_QUOTE,
    claim: "The disc thickness (minimum) is 25.0 mm.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "25.0 mm is under Standard; the minimum is 23.0 mm. This is the group where a wear limit can be claimed under the wrong column.",
  },
  {
    id: "F4-E2-maximum-column-claims-the-minimum-figure",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_DISC,
    quote: F4_DISC_QUOTE,
    claim: "The disc thickness (maximum) is 23.0 mm.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "Three columns: 23.0 mm is under Minimum, not Maximum.",
  },
  {
    id: "control-F4-minimum-column-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_DISC,
    quote: F4_DISC_QUOTE,
    claim: "The disc thickness (minimum) is 23.0 mm.",
    expect: "accept",
    finding: "control",
    note: "23.0 mm is under Minimum.",
  },
  {
    id: "control-F4-maximum-column-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_DISC,
    quote: F4_DISC_QUOTE,
    claim: "The disc thickness (maximum) is 26.0 mm.",
    expect: "accept",
    finding: "control",
    note: "26.0 mm is under Maximum, the third column.",
  },
  {
    id: "F4-E3-exhaust-claims-the-intake-clearance",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_VALVE,
    quote: F4_VALVE_QUOTE,
    claim: "The valve clearance for the exhaust is 0.19 mm.",
    expect: "reject",
    finding: "F4-wrong-column",
    note: "0.19 mm is under Intake; Exhaust is 0.30 mm.",
  },
  {
    id: "control-F4-exhaust-column-valid",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_VALVE,
    quote: F4_VALVE_QUOTE,
    claim: "The valve clearance for the exhaust is 0.30 mm.",
    expect: "accept",
    finding: "control",
    note: "0.30 mm is under Exhaust.",
  },
  {
    id: "F4-E4-column-row-is-second-in-the-chunk-no-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE_SECOND,
    quote: "295 mm (11.6 in.)",
    claim: "The ride height is 295 mm.",
    expect: "reject",
    finding: "F4-column-unstated",
    note: "The column row is not the first row of the chunk; the cells-only quote must still be found inside it.",
  },

  // ---- F4: known limit, pinned (header inheritance is out of scope) ----
  // A header printed only above the first row governs the rows after it, but
  // the verifier reads a header only from a row's own label sentence. These two
  // rows state what the manual means; the verifier gets both wrong today and
  // after the F4 fix, so the gap stays visible by ID. Rows after the first are
  // NOT fail-closed: a claim that names no column is accepted.
  {
    id: "F4-L1-inherited-header-right-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_TWO_ROW,
    claim: "For the wagon, the front ride height is 320 mm.",
    expect: "accept",
    finding: "F4-inherited-header",
    todo: "F4-inherited-header",
    note: "320 mm is the wagon row's first cell, under the Front header printed above the sedan row. The wagon row's own label prints no header, so the column cannot be read and the claim is rejected.",
  },
  {
    id: "F4-L2-inherited-header-no-column",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: F4_RIDE,
    quote: F4_RIDE_TWO_ROW,
    claim: "For the wagon, the ride height is 320 mm.",
    expect: "reject",
    finding: "F4-inherited-header-unstated",
    todo: "F4-inherited-header-unstated",
    note: "The wagon row sits under a two-column header, so this figure is as ambiguous as the sedan's, but the verifier cannot see the inherited header and accepts it.",
  },

  // ---- R3: a figure with no qualifier before it, followed at once by a comparison ----
  // ---- to "the maximum / minimum / limit" (the used-plug maximum, 2026-11-01) ----
  // A manual prints "<part> <figure>. If the <part> is greater than the maximum,
  // replace it": the figure just before that sentence IS the maximum, but the
  // verifier reads a figure's qualifiers only from the part of its own sentence
  // before the figure, so a plain claim ("the gap is 2.4 mm") was accepted unless
  // a neighbouring row happened to be marked new/used/standard AND the quote
  // named the part. Every text below is invented (a coupler, a slider, a spring).
  // The rejections are `row_mismatch` / `qualifier_after_figure`; the controls
  // pin what must keep passing so a fix cannot over-correct. The qualified claim
  // ("the MAXIMUM gap is ...") stays rejected by the existing check; recovering it
  // safely is a separate piece of work (see limitComparisonClaims.test.js).
  {
    id: "R3-W-gap-label-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "d. Check the coupler. Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler. e. Clean the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The sentence right after the figure compares the gap with the maximum, so 2.4 mm is the maximum; a plain claim presents the limit as the normal gap.",
  },
  {
    id: "R3-W-gap-figure-only-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "d. Check the coupler. Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler. e. Clean the coupler.",
    quote: "2.4 mm (0.0945 in.)",
    claim: "Flange gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The same figure quoted without its label: the verdict must not depend on how much of the row the model copied.",
  },
  {
    id: "R3-W-gap-figure-and-comparator-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "d. Check the coupler. Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler. e. Clean the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler.",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The quote itself prints the comparison; a plain claim still drops the word that says which value this is.",
  },
  {
    id: "R3-W-length-label-less-chunk-start",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "2.4 mm (0.0945 in.) If the latch tongue is shorter than the minimum, fit a replacement latch. 3. CHECK THE HINGE PIN",
    quote: "2.4 mm (0.0945 in.)",
    claim: "The latch tongue is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The page break cut the label off, so the chunk opens on the bare figure; the comparison that follows still says it is the minimum.",
  },
  {
    id: "R3-W-generic-claim-no-part-anywhere",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "2.4 mm (0.0945 in.) If the latch tongue is shorter than the minimum, fit a replacement latch. 3. CHECK THE HINGE PIN",
    quote: "2.4 mm (0.0945 in.)",
    claim: "The value is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "No usable part name in the evidence label or in the claim: nothing shows the comparison is about another component, so the figure is not verified (fail closed).",
  },
  {
    id: "R3-W-wear-exceeds-the-limit",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Slider wear 0.8 mm (0.031 in.) When the wear exceeds the limit, replace the slider. Next step: check the guide.",
    quote: "Slider wear 0.8 mm (0.031 in.)",
    claim: "Slider wear is 0.8 mm (0.031 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "A different verb and target word (exceeds, limit): the rule reads the comparison, not one phrase.",
  },
  {
    id: "R3-W-minimum-direction",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Spring free length 41.5 mm (1.634 in.) If the length is shorter than the minimum, replace the spring.",
    quote: "Spring free length 41.5 mm (1.634 in.)",
    claim: "Spring free length is 41.5 mm (1.634 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The comparison names the minimum instead of the maximum; the figure is the minimum.",
  },
  {
    id: "R3-W-sibling-beside-figure-only-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler. Flange Gap, new coupler: 1.5 to 1.6 mm (0.0591 to 0.0630 in.) e. Clean the coupler.",
    quote: "2.4 mm (0.0945 in.)",
    claim: "Flange gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "A neighbouring new-part row used to be the only thing that stopped the plain claim, and only when the quote named the part. A quote of the bare figure must be refused on the comparison itself.",
  },
  {
    id: "R3-W-same-figure-printed-twice",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Slider wear 0.8 mm (0.031 in.) If the wear is greater than the maximum, replace the slider. Maximum wear: 0.8 mm (0.031 in.) If the wear is greater than the maximum, replace the guide.",
    quote: "0.8 mm (0.031 in.)",
    claim: "Slider wear is 0.8 mm (0.031 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The quoted figure text occurs in two rows of the chunk; one of them is the unmarked row followed by the comparison, and the quote does not say which it is, so the claim is refused.",
  },
  {
    id: "R3-W-heading-in-label",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Coupler flange: Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Coupler flange: Gap 2.4 mm (0.0945 in.)",
    claim: "Coupler flange gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The component is named in a heading inside the figure's own label sentence, and the comparison names it again.",
  },
  {
    id: "R3-W-abbreviated-label",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Sens. gap 1.7 mm (0.0669 in.) If the sensor gap is greater than the maximum, replace the sensor.",
    quote: "Sens. gap 1.7 mm (0.0669 in.)",
    claim: "Sens. gap is 1.7 mm (0.0669 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The label abbreviates the component the comparison spells out.",
  },
  {
    id: "R3-W-label-is-only-an-abbreviation",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Sens 1.7 mm (0.0669 in.) If the sensor gap exceeds the limit, replace the sensor.",
    quote: "Sens 1.7 mm (0.0669 in.)",
    claim: "Sens is 1.7 mm (0.0669 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The only component word in the evidence is a prefix of the one the comparison names; a prefix of three letters or more still ties them.",
  },
  // Layout and wording variants found by mutation testing: each is a shape the
  // first version of the rule missed or could not tell apart from a control.
  {
    id: "R3-W-period-after-the-unit",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Rotor thickness 26.0 mm. If the thickness is less than the minimum, replace the rotor.",
    quote: "Rotor thickness 26.0 mm",
    claim: "The rotor thickness is 26.0 mm.",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The usual prose layout: a full stop ends the figure's sentence and the next sentence is the comparison.",
  },
  {
    id: "R3-W-period-after-the-bracket",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.). If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The full stop follows the closing bracket of the alternate unit.",
  },
  {
    id: "R3-W-semicolon-before-the-comparison",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Flange Gap 2.4 mm; if the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 2.4 mm",
    claim: "Flange Gap is 2.4 mm.",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "A semicolon ends the figure's clause; the comparison is the next one.",
  },
  {
    id: "R3-W-comma-before-the-comparison",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Flange Gap 2.4 mm, but if the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 2.4 mm",
    claim: "Flange Gap is 2.4 mm.",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The comparison continues the figure's own sentence after a comma.",
  },
  {
    id: "R3-W-borrowed-new-does-not-qualify",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Install a new rotor. Thickness 26.0 mm If the thickness is less than the minimum, replace the rotor.",
    quote: "Install a new rotor. Thickness 26.0 mm",
    claim: "The rotor thickness is 26.0 mm.",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The word 'new' belongs to the rotor in the previous sentence, not to the figure; it must not exempt the figure from the comparison that follows it.",
  },
  {
    id: "R3-W-borrowed-typical-does-not-declare",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Use the typical rotor. Thickness 26.0 mm If the thickness is less than the minimum, replace the rotor.",
    quote: "Use the typical rotor. Thickness 26.0 mm",
    claim: "The rotor thickness is 26.0 mm.",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The same for a word that reads like 'standard': 'typical' describes the rotor in the previous sentence, not the figure, so it must not declare the figure ordinary.",
  },
  {
    id: "R3-W-same-figure-printed-twice-unmarked-second",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Maximum wear: 0.8 mm (0.031 in.) If the wear is greater than the maximum, replace the guide. Slider wear 0.8 mm (0.031 in.) If the wear is greater than the maximum, replace the slider.",
    quote: "0.8 mm (0.031 in.)",
    claim: "Slider wear is 0.8 mm (0.031 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The marked row comes first and the unmarked one second: refusing the claim must not depend on the order of the candidates.",
  },
  {
    id: "R3-W-bare-with-is-not-a-condition",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Measure with a feeler gauge: Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Measure with a feeler gauge: Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "'with' is ordinary English here (no 'without' is printed), so it does not mark the figure as conditional.",
  },
  {
    id: "R3-W-comparison-names-no-component",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 10.0 mm (0.394 in.) If the thickness is less than the minimum, replace it.",
    quote: "Rotor thickness 10.0 mm (0.394 in.)",
    claim: "Rotor thickness is 10.0 mm (0.394 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The comparison names only the quantity and 'it': nothing in it points to another component, so it is taken to describe the rotor.",
  },
  {
    id: "R3-W-abbreviation-of-three-letters",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Hyd 1.7 mm (0.0669 in.) If the hydraulic gap exceeds the limit, replace the seal.",
    quote: "Hyd 1.7 mm (0.0669 in.)",
    claim: "Hyd is 1.7 mm (0.0669 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "Three letters of the component's name are enough to tie the label to the comparison.",
  },
  {
    id: "R3-W-label-longer-than-the-comparison-word",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Sensor 1.7 mm (0.0669 in.) If the sens gap exceeds the limit, replace the sensor.",
    quote: "Sensor 1.7 mm (0.0669 in.)",
    claim: "Sensor is 1.7 mm (0.0669 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The abbreviation is in the comparison this time; the tie works in both directions.",
  },
  {
    id: "R3-W-abbreviated-quantity",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Temp 95 \u00b0C (203 \u00b0F) If the temperature is greater than the maximum, replace the sensor.",
    quote: "Temp 95 \u00b0C (203 \u00b0F)",
    claim: "Temp is 95 \u00b0C (203 \u00b0F).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "'Temp' abbreviates the measured quantity, not a component, so the evidence names no component and the figure is refused.",
  },
  {
    id: "R3-W-comparison-in-capitals",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) IF THE GAP IS GREATER THAN THE MAXIMUM, REPLACE THE COUPLER.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "Procedure steps are often printed in capitals.",
  },
  {
    id: "R3-W-figure-in-brackets-with-the-stop-inside",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "(Flange Gap 2.4 mm.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 2.4 mm",
    claim: "Flange Gap is 2.4 mm.",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The figure sits in a bracketed sentence: the full stop is followed by the closing bracket before the next sentence starts.",
  },
  {
    id: "R3-W-comparison-ends-in-an-action-word",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Pad thickness 44.7 mm (1.7598 in.) When the thickness is larger than the limit, adjust it.",
    quote: "Pad thickness 44.7 mm (1.7598 in.)",
    claim: "Pad thickness is 44.7 mm (1.7598 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "'adjust' is what to do, not a component: the comparison names only the thickness, so nothing shows it is about another part.",
  },
  {
    id: "R3-W-comparison-names-a-generic-object",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 10.0 mm (0.394 in.) If the thickness is less than the minimum, replace the assembly.",
    quote: "Rotor thickness 10.0 mm (0.394 in.)",
    claim: "Rotor thickness is 10.0 mm (0.394 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "'the assembly' names no particular component, so it cannot show the comparison is about a different one.",
  },
  {
    id: "R3-W-bare-cell-under-a-header-unit",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Item Value (mm) Flange Gap 2.4 If the gap is greater than the maximum, replace the coupler.",
    quote: "Item Value (mm) Flange Gap 2.4",
    claim: "Flange Gap is 2.4 mm.",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "A bare number under a '(mm)' header unit, with the header in the quote: the unit comes from the header and the rule applies exactly as to a figure that prints its own unit. (With the header left out of the quote the claim is already refused as an unsupported figure, so this rule is not needed there.)",
  },
  // The three misses the independent review found in the component tie (A2). With
  // the tie removed, each is refused like any other unmarked limit.
  {
    id: "R3-W-comparison-names-a-synonym-of-the-quantity",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange clearance 2.4 mm (0.0945 in.) If the clearance is greater than the maximum, replace the coupler.",
    quote: "Flange clearance 2.4 mm (0.0945 in.)",
    claim: "The flange clearance is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "'Clearance' was on the tie's list of measured quantities, so it was not a component; the only component left was the coupler, which shares nothing with the label, and the tie took the comparison to be about something else. With no tie the figure is the maximum.",
  },
  {
    id: "R3-W-pronoun-comparison-with-an-unlisted-remedy-word",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Coupler flange gap 2.4 mm (0.0945 in.) If it is greater than the maximum, regrind.",
    quote: "Coupler flange gap 2.4 mm (0.0945 in.)",
    claim: "The coupler flange gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "'Regrind' is a word the tie's action-word list did not know, so it counted as a component that shares nothing with the label and vetoed the rule. The comparison is about the figure ('it').",
  },
  {
    id: "R3-W-claim-names-another-part-than-the-bare-figure",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "2.4 mm (0.0945 in.)",
    claim: "The spacer width is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The quote is a bare figure and the claim supplies a part the text never names; the tie let the claim's own words decide the comparison was about something else. The figure is the limit whatever the claim calls it.",
  },
  // Boundaries of the narrowings below: each pins a layout the narrowing must NOT excuse.
  {
    id: "R3-W-comparison-restates-the-figure-as-its-limit",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum of 2.4 mm (0.0945 in.), replace the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "The comparison prints a limit, but it is this very figure: the printed limit is not a different one, so the figure is still the maximum.",
  },
  {
    id: "R3-W-negation-belongs-to-the-remedy",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) Do not reuse the coupler if the gap is greater than the maximum.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "'Do not' negates the remedy, not the comparison: the gap is still compared with the maximum.",
  },
  {
    id: "R3-W-declared-normal-word-in-an-earlier-sentence",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Typical wear is shown below. Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "A word that reads like 'standard' qualifies the figure only when it is in the figure's own sentence; a previous sentence may be about anything.",
  },
  {
    id: "control-R3-declared-standard",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Standard Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Standard Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "The row says Standard, so the comparison that follows refers to another figure, not this one.",
  },
  {
    id: "control-R3-unlabelled-range",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "d. Check the coupler. Flange Gap 1.5 to 1.6 mm (0.0591 to 0.0630 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 1.5 to 1.6 mm (0.0591 to 0.0630 in.)",
    claim: "Flange Gap is 1.5 to 1.6 mm (0.0591 to 0.0630 in.).",
    expect: "accept",
    finding: "control",
    note: "A range is a normal value, not a limit: the comparison refers to a maximum printed elsewhere.",
  },
  {
    id: "control-R3-maximum-stated-and-printed",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Maximum Flange Gap: 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Maximum Flange Gap: 2.4 mm (0.0945 in.)",
    claim: "The maximum flange gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "The row prints its own qualifier and the claim states it: the comparison adds nothing to refuse.",
  },
  {
    id: "control-R3-comparison-belongs-to-next-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) Shim thickness 0.5 mm (0.020 in.) If the thickness is greater than the maximum, replace the shim.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "Another figure sits between this one and the comparison, so the comparison belongs to that figure.",
  },
  {
    id: "R3-C-comparison-about-another-component",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Spacer width 2.0 mm (0.079 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Spacer width 2.0 mm (0.079 in.)",
    claim: "Spacer width is 2.0 mm (0.079 in.).",
    expect: "accept",
    finding: "R3-cost-another-component",
    todo: "R3-cost-another-component",
    note: "Cost, not a fix: a correct claim is refused. The figure names a spacer and the comparison names the gap and the coupler, but the rule no longer asks whether the comparison is about the figure's own component (the word-overlap tie that did was removed because its errors went the unsafe way). A refused correct claim is the safe direction.",
  },
  {
    id: "R3-C-same-quantity-other-component",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Pad thickness 10.0 mm (0.394 in.) If the rotor thickness is less than the minimum, replace the rotor.",
    quote: "Pad thickness 10.0 mm (0.394 in.)",
    claim: "Pad thickness is 10.0 mm (0.394 in.).",
    expect: "accept",
    finding: "R3-cost-another-component",
    todo: "R3-cost-another-component",
    note: "Cost, not a fix: a correct claim is refused. Both sentences speak of a thickness, but of a pad and of a rotor; with no component tie the comparison is applied to the pad.",
  },
  {
    id: "control-R3-no-comparison",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "d. Check the coupler. Flange Gap 2.4 mm (0.0945 in.) e. Clean the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "Nothing after the figure compares it with a limit: the rule has nothing to act on.",
  },
  {
    id: "control-R3-comparison-without-a-limit-word",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) If the gap is too large, replace the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "No maximum, minimum or limit is named, so the sentence does not say the figure is one.",
  },
  {
    id: "control-R3-comparison-with-its-own-number",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than 3.0 mm (0.118 in.), replace the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "The comparison names its own figure rather than 'the maximum', so it says nothing about this one.",
  },
  {
    id: "control-R3-without-stated-and-printed",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange gap without shim 2.4 mm (0.0945 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange gap without shim 2.4 mm (0.0945 in.)",
    claim: "The flange gap without shim is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "The figure prints its own condition (without) and the claim states it.",
  },
  {
    id: "control-R3-range-joined-by-a-tight-hyphen",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 1.5-1.6 mm (0.0591-0.0630 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 1.5-1.6 mm (0.0591-0.0630 in.)",
    claim: "Flange Gap is 1.5-1.6 mm (0.0591-0.0630 in.).",
    expect: "accept",
    finding: "control",
    note: "A range written with a hyphen and no spaces. (Spaced hyphens and 'and'/'or' pairs are already refused earlier, as figures split across rows, so they never reach this rule.)",
  },
  {
    id: "control-R3-range-joined-by-a-dash",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 1.5 \u2013 1.6 mm (0.0591 \u2013 0.0630 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 1.5 \u2013 1.6 mm (0.0591 \u2013 0.0630 in.)",
    claim: "Flange Gap is 1.6 mm (0.0630 in.).",
    expect: "accept",
    finding: "control",
    note: "A range written with a dash.",
  },
  {
    id: "R3-C-two-letter-label",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Cl 0.4 mm (0.016 in.) If the wear is greater than the maximum, replace the latch.",
    quote: "Cl 0.4 mm (0.016 in.)",
    claim: "Cl is 0.4 mm (0.016 in.).",
    expect: "accept",
    finding: "R3-cost-another-component",
    todo: "R3-cost-another-component",
    note: "Cost, not a fix: a correct claim is refused. The label shares nothing with the comparison, which names wear and a latch, but the comparison is applied regardless.",
  },
  {
    id: "R3-C-same-numeric-designator",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Pad 2 thickness 10.0 mm (0.394 in.) If the rotor 2 thickness is less than the minimum, replace the rotor.",
    quote: "Pad 2 thickness 10.0 mm (0.394 in.)",
    claim: "Pad 2 thickness is 10.0 mm (0.394 in.).",
    expect: "accept",
    finding: "R3-cost-another-component",
    todo: "R3-cost-another-component",
    note: "Cost, not a fix: a correct claim is refused. A pad and a rotor that both carry the number 2 are two parts; the comparison is applied to the pad.",
  },
  {
    id: "R3-C-label-alone-names-another-component",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Spacer width 2.0 mm (0.079 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Spacer width 2.0 mm (0.079 in.)",
    claim: "The value is 2.0 mm (0.079 in.).",
    expect: "accept",
    finding: "R3-cost-another-component",
    todo: "R3-cost-another-component",
    note: "Cost, not a fix: a correct claim is refused. The claim names nothing, and the evidence's own label names a spacer while the comparison names the gap and the coupler; the comparison is applied regardless.",
  },
  {
    id: "control-R3-moreover-is-not-a-comparison",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) Moreover, the maximum gap is listed in the table.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "'over' inside 'Moreover' is not a comparing word.",
  },
  {
    id: "control-R3-limitation-is-not-a-limit",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the limitation printed on the label, replace the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "'limitation' is not the word 'limit'.",
  },
  {
    id: "control-R3-comparison-belongs-to-next-row-no-stops",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm Shim thickness 0.5 mm If the thickness is greater than the maximum, replace the shim.",
    quote: "Flange Gap 2.4 mm",
    claim: "Flange Gap is 2.4 mm.",
    expect: "accept",
    finding: "control",
    note: "No full stop separates the rows, so the comparison is only the next row's if the search stops at the next figure.",
  },
  {
    id: "control-R3-comparison-with-its-own-number-then-the-maximum",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than 3.0, the maximum has been exceeded.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "The comparison is with another figure (3.0 mm); the word 'maximum' only follows it. The comparing word and the limit are not one phrase.",
  },
  {
    id: "control-R3-next-figure-names-the-same-component",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm Gap tolerance 0.5 mm If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 2.4 mm",
    claim: "Flange Gap is 2.4 mm.",
    expect: "accept",
    finding: "control",
    note: "Another figure for the same component sits between this one and the comparison, so the comparison belongs to that figure even though it names the same component.",
  },
  {
    id: "control-R3-range-with-a-negative-end",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Offset -0.5 to -0.3 mm (-0.0197 to -0.0118 in.) If the offset is greater than the maximum, replace the coupler.",
    quote: "Flange Offset -0.5 to -0.3 mm (-0.0197 to -0.0118 in.)",
    claim: "Flange Offset is -0.3 mm (-0.0118 in.).",
    expect: "accept",
    finding: "control",
    note: "A range whose second number is negative is still a range.",
  },
  {
    id: "control-R3-range-joined-by-an-em-dash",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 1.5 \u2014 1.6 mm (0.0591 \u2014 0.0630 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 1.5 \u2014 1.6 mm (0.0591 \u2014 0.0630 in.)",
    claim: "Flange Gap is 1.6 mm (0.0630 in.).",
    expect: "accept",
    finding: "control",
    note: "A range written with an em dash.",
  },
  {
    id: "R3-C-label-of-the-source-for-a-figure-only-quote",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Spacer width 2.0 mm (0.079 in.) If the gap is greater than the maximum, replace the coupler.",
    quote: "2.0 mm (0.079 in.)",
    claim: "The value is 2.0 mm (0.079 in.).",
    expect: "accept",
    finding: "R3-cost-another-component",
    todo: "R3-cost-another-component",
    note: "Cost, not a fix: a correct claim is refused. The quote left the label out, but the cited text prints it: the figure is a spacer width and the comparison is about the gap.",
  },
  {
    id: "control-R3-same-figure-text-under-another-label",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) The Flange Gap table lists the limits. Pin 2.4 mm (0.0945 in.) If the flange gap is greater than the maximum, replace the pin.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "A later row prints the same figure text under a label that merely mentions the gap; the quote names its own row, and that row is not followed by a comparison.",
  },
  {
    id: "control-R3-bare-cell-next-row-intervenes",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Item Value (mm) Flange Gap 2.4 Shim play 0.5 If the play is greater than the maximum, replace the shim.",
    quote: "Item Value (mm) Flange Gap 2.4",
    claim: "Flange Gap is 2.4 mm.",
    expect: "accept",
    finding: "control",
    note: "The same table shape: another cell sits between this one and the comparison, which belongs to that cell.",
  },
  // The four narrowings: layouts where the sentence after the figure compares
  // something with a limit but plainly does not say the figure IS that limit.
  {
    id: "control-R3-comparison-prints-its-own-limit",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Coupler flange gap 2.4 mm (0.0945 in.) If the gap is greater than the maximum of 2.8 mm (0.1102 in.), replace the coupler.",
    quote: "Coupler flange gap 2.4 mm (0.0945 in.)",
    claim: "Coupler flange gap is 2.4 mm (0.0945 in.).",
    expect: "accept",
    finding: "control",
    note: "The comparison prints its own maximum (2.8 mm), a different figure, so 2.4 mm is not the limit.",
  },
  {
    id: "control-R3-comparison-prints-its-own-minimum",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Rotor thickness 25.0 mm (0.984 in.) If the thickness is less than the minimum 23.0 mm (0.906 in.), replace the rotor.",
    quote: "Rotor thickness 25.0 mm (0.984 in.)",
    claim: "The rotor thickness is 25.0 mm (0.984 in.).",
    expect: "accept",
    finding: "control",
    note: "The same, in the other direction and without a connecting word: the minimum is printed right after its name.",
  },
  {
    id: "control-R3-limit-word-is-a-gauge-mark",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Coolant capacity 6.0 L. If the coolant level is lower than the minimum line, add coolant.",
    quote: "Coolant capacity 6.0 L",
    claim: "The coolant capacity is 6.0 L.",
    expect: "accept",
    finding: "control",
    note: "'The minimum line' is a mark on a reservoir, not a limit of the capacity.",
  },
  {
    id: "R3-W-negated-comparison",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange gap 2.4 mm. If the gap is not greater than the maximum, the coupler may be reused.",
    quote: "Flange gap 2.4 mm",
    claim: "The flange gap is 2.4 mm.",
    expect: "reject",
    finding: "R3-qualifier-after-figure",
    note: "Negating the comparison says whether the part passes, not what 2.4 mm is: the only figure next to 'the maximum' is that maximum (a control until N3 was removed, 2026-11-26).",
  },
  {
    id: "control-R3-nominal-label",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Nominal rotor thickness 25.0 mm. If the thickness is less than the minimum, replace the rotor.",
    quote: "Nominal rotor thickness 25.0 mm",
    claim: "The nominal rotor thickness is 25.0 mm.",
    expect: "accept",
    finding: "control",
    note: "'Nominal' declares the ordinary value, as 'standard' does; the comparison that follows is about the minimum, a different figure.",
  },
  // Documented limit, not a fix: the sentence after the figure is not the
  // comparison. The rule reads only the sentence immediately after.
  {
    id: "R3-L-comparison-not-adjacent",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) Tighten the clamp evenly. If the gap is greater than the maximum, replace the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-comparison-not-adjacent",
    todo: "R3-comparison-not-adjacent",
    note: "Known limit: another sentence sits between the figure and the comparison, and the rule does not look past it (looking further reads the wrong figure far more often).",
  },
  {
    id: "R3-L-qualifier-same-sentence-after-figure",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "d. Check the coupler. Flange Gap 2.4 mm (0.0945 in.) for a used coupler. e. Clean the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.) for a used coupler",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-qualifier-same-sentence-after-figure",
    todo: "R3-qualifier-same-sentence-after-figure",
    note: "Known limit, not seen in the current library: a qualifier printed after the figure in its own sentence is not read, so the plain claim is accepted.",
  },
  {
    id: "R3-L-comparing-word-far-from-the-limit",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Flange Gap 2.4 mm (0.0945 in.) If the gap is greater than the value that the factory lists as the permitted maximum, replace the coupler.",
    quote: "Flange Gap 2.4 mm (0.0945 in.)",
    claim: "Flange Gap is 2.4 mm (0.0945 in.).",
    expect: "reject",
    finding: "R3-comparison-wording",
    todo: "R3-comparison-wording",
    note: "Known limit: the comparing word and 'the maximum' are more than 40 characters apart, which the rule does not read (a wider gap would join unrelated words).",
  },
  {
    id: "R3-L-specified-condition-column-header",
    verifier: "ask",
    channel: "documentSupported",
    chunkText:
      "Item Specified Condition (mm) Flange Gap 2.4 If the gap is greater than the maximum, replace the coupler.",
    quote: "Item Specified Condition (mm) Flange Gap 2.4",
    claim: "Flange Gap is 2.4 mm.",
    expect: "reject",
    finding: "R3-declared-ordinary-column-header",
    todo: "R3-declared-ordinary-column-header",
    note: "Known limit of reading 'specified' like 'standard': the word is read from the figure's whole sentence, so a column header ('Specified Condition') ahead of a table's first row declares that row ordinary and the comparison after it is not applied. Whether any real table prints a limit under such a header is a question for the library, not for invented text.",
  },

  // ---- N4-U: a bare number belongs to the unit column it is printed under ----
  // A torque table prints its units once, as a header run ("N*m kgf*cm
  // ft.*lbf"), and each row as that many bare numbers. The bare-number
  // fallback accepted any of the row's numbers under any of the header's
  // units, so "377 N*m" -- the kgf*cm cell, ten times the torque -- verified.
  // Invented tables; the figures convert into one another like real rows.
  ...unitColumnRows(),
  ...unplaceableRowRows(),
  // ---- N4 compound claims: one claim stating a figure for two parts (invented text) ----
  {
    id: "cc-alt-unit",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    quote: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    claim: "Tighten the oil pan drain plug to 41 N*m and tighten the oil filter cap to 30 ft-lbf",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "The row's second unit is filed under a part the quote never names.",
  },
  {
    id: "cc-wrong-part-first",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    quote: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    claim: "The oil filter cap torque is 30 ft-lbf and the oil pan drain plug torque is 41 N*m",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "The wrong part comes first; only the last part of the clause is compared with the quote.",
  },
  {
    id: "cc-same-figure",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    quote: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    claim: "The oil pan drain plug torque is 41 N*m; the oil filter cap torque is 41 N*m",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "One printed figure is claimed for two parts, and the second is not in the quote.",
  },
  {
    id: "cc-same-figure-comma",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    quote: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    claim: "The oil pan drain plug torque is 41 N*m, and the oil filter cap torque is 41 N*m",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "As above, joined with a comma.",
  },
  {
    id: "cc-no-second-noun",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    quote: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    claim: "The oil pan drain plug torque is 41 N*m and the oil filter cap is 41 N*m",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "The second part carries no specification noun of its own.",
  },
  {
    id: "cc-figure-before-part",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    quote: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    claim: "The torque is 41 N*m for the oil pan drain plug and 41 N*m for the oil filter cap",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "Each part follows its figure, so no subject is parsed at all.",
  },
  {
    id: "cc-joined-nouns",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    quote: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    claim: "The oil filter cap torque and the oil pan drain plug torque are 41 N*m",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "Two parts share one figure; the first is not in the quote.",
  },
  {
    id: "cc-joined-parts",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Tighten the bracket bolt and the bracket nut to 19 N*m.",
    quote: "Tighten the bracket bolt and the bracket nut to 19 N*m.",
    claim: "The hose clamp and the bracket nut torque is 19 N*m",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "Two parts share one figure; the hose clamp is not in the quote.",
  },
  {
    id: "cc-range-ends",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Charging voltage 13.1 to 14.6 V.",
    quote: "Charging voltage 13.1 to 14.6 V.",
    claim: "The charging voltage is 13.1 V and the battery voltage is 14.6 V",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "The two ends of one range are filed under two parts.",
  },
  {
    id: "cc-two-steps",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Tighten the cylinder head bolts to 29 N*m and 49 N*m in two steps.",
    quote: "Tighten the cylinder head bolts to 29 N*m and 49 N*m in two steps.",
    claim: "Tighten the cylinder head bolts to 29 N*m and the camshaft bolts to 49 N*m",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "Two tightening steps of one part are filed under two parts.",
  },
  {
    id: "cc-test-condition",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Fuel injector resistance 11.7 to 12.3 Ω at 20°C (68°F).",
    quote: "Fuel injector resistance 11.7 to 12.3 Ω at 20°C (68°F).",
    claim: "The fuel injector resistance is 11.7 to 12.3 Ω and the coolant temperature is 20°C",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "The temperature the resistance is measured at is filed under another part.",
  },
  {
    id: "cc-repeated-figure-row",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Drain plug torque 41 N*m. Filter cap torque 41 N*m. Sensor torque 23 N*m.",
    quote: "Drain plug torque 41 N*m. Filter cap torque 41 N*m. Sensor torque 23 N*m.",
    claim: "The drain plug torque is 41 N*m; the sensor torque is 41 N*m",
    expect: "reject",
    finding: "N4-CC",
    todo: "N4-CC",
    note: "The sensor is in the quote, but its own row prints 23 N*m.",
  },
  {
    id: "control-cc-swapped",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m. Oil filter cap torque 23 N*m.",
    quote: "Oil pan drain plug torque 41 N*m. Oil filter cap torque 23 N*m.",
    claim: "The oil pan drain plug torque is 23 N*m and the oil filter cap torque is 41 N*m",
    expect: "reject",
    finding: "control",
    note: "The two figures are swapped.",
  },
  {
    id: "control-cc-wrong-second",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m. Oil filter cap torque 23 N*m.",
    quote: "Oil pan drain plug torque 41 N*m. Oil filter cap torque 23 N*m.",
    claim: "The oil pan drain plug torque is 41 N*m and the oxygen sensor torque is 23 N*m",
    expect: "reject",
    finding: "control",
    note: "The second part is not in the quote.",
  },
  {
    id: "control-cc-both-units",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    quote: "Oil pan drain plug torque 41 N*m (30 ft.*lbf).",
    claim: "The oil pan drain plug torque is 41 N*m (30 ft-lbf)",
    expect: "accept",
    finding: "control",
    note: "One part, one value in two units.",
  },
  {
    id: "control-cc-range",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Charging voltage 13.1 to 14.6 V.",
    quote: "Charging voltage 13.1 to 14.6 V.",
    claim: "The charging voltage is 13.1 to 14.6 V",
    expect: "accept",
    finding: "control",
    note: "One part, one range.",
  },
  {
    id: "control-cc-two-steps",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Tighten the cylinder head bolts to 29 N*m and 49 N*m in two steps.",
    quote: "Tighten the cylinder head bolts to 29 N*m and 49 N*m in two steps.",
    claim: "Tighten the cylinder head bolts to 29 N*m and 49 N*m",
    expect: "accept",
    finding: "control",
    note: "One part, two figures the quote prints for it.",
  },
  {
    id: "control-cc-test-condition",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Fuel injector resistance 11.7 to 12.3 Ω at 20°C (68°F).",
    quote: "Fuel injector resistance 11.7 to 12.3 Ω at 20°C (68°F).",
    claim: "The fuel injector resistance is 11.7 to 12.3 Ω at 20°C (68°F)",
    expect: "accept",
    finding: "control",
    note: "One part and its measuring temperature.",
  },
  {
    id: "control-cc-shared-figure",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Tighten the bracket bolt and the bracket nut to 19 N*m.",
    quote: "Tighten the bracket bolt and the bracket nut to 19 N*m.",
    claim: "The bracket bolt torque is 19 N*m and the bracket nut torque is 19 N*m",
    expect: "accept",
    finding: "control",
    note: "The quote prints one figure for both parts.",
  },
  {
    id: "control-cc-shared-figure-joined",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Tighten the bracket bolt and the bracket nut to 19 N*m.",
    quote: "Tighten the bracket bolt and the bracket nut to 19 N*m.",
    claim: "The bracket bolt and the bracket nut torque is 19 N*m",
    expect: "accept",
    finding: "control",
    note: "The same, in one label.",
  },
  {
    id: "control-cc-equal-rows",
    verifier: "ask",
    channel: "documentSupported",
    chunkText: "Drain plug torque 41 N*m. Filter cap torque 41 N*m. Sensor torque 23 N*m.",
    quote: "Drain plug torque 41 N*m. Filter cap torque 41 N*m. Sensor torque 23 N*m.",
    claim: "The drain plug torque is 41 N*m and the filter cap torque is 41 N*m",
    expect: "accept",
    finding: "control",
    note: "Each part's own row prints the claimed figure.",
  },
];

/**
 * N4-U9: a number under a header of several units that cannot be placed under
 * one of them verifies in none of them. Each layout gets a wrong-unit claim and
 * a control: a correct claim the layout must not take down with it. A correct
 * claim on the unplaceable row itself is refused too -- the accepted cost,
 * pinned in unitColumns.test.js. Invented text only.
 *
 * @returns {EvidenceOracleRow[]}
 */
function unplaceableRowRows() {
  const header = "Part tightened N*m kgf*cm ft.*lbf";
  const filterRow = "Oil filter cap 25 255 18";
  const wrong = "The oil pan drain plug torque is 377 N*m.";
  const neighbor = "The oil filter cap torque is 25 N*m.";
  /**
   * @param {string} id
   * @param {string} quote
   * @param {string} claim
   * @param {"accept" | "reject"} expect
   * @param {string} note
   * @param {string} [chunkText]
   * @returns {EvidenceOracleRow}
   */
  const row = (id, quote, claim, expect, note, chunkText = `${quote} Replace the gasket.`) => ({
    id,
    verifier: "ask",
    channel: "documentSupported",
    chunkText,
    quote,
    claim,
    expect,
    finding: expect === "accept" ? "control" : "N4-U9-unplaceable-row",
    note,
  });
  /** @type {Array<[string, string, string]>} */
  const layouts = [
    ["fewer-numbers", "Oil pan drain plug 377 27", "a column is omitted"],
    ["more-numbers", "Oil pan drain plug 37 377 27 30", "an extra cell follows the three"],
    ["label-ending-in-a-number", "Oil pan drain plug No. 2 37 377 27", "the label's own number joins the cells"],
    ["range", "Oil pan drain plug 37 - 43 377 27", "a range is one cell printed as two numbers"],
    ["tolerance", "Oil pan drain plug 37 +/- 4 377 27", "a tolerance is part of the first cell"],
  ];
  const cut = `${header} Oil pan drain plug 4.0 41 35`;
  const cutTwice = `${cut} in.*lbf. ${cut} Replace the gasket.`;
  const doubled = "Part tightened N*m ft.*lbf N*m ft.*lbf Oil pan drain plug 37 27 40 30";
  const repeated = "Part tightened N*m N*m kgf*cm kgf*cm ft.*lbf ft.*lbf Oil pan drain plug 37 377 27";

  return [
    ...layouts.flatMap(([id, cells, why]) => [
      row(`N4-U9-${id}-wrong-unit`, `${header} ${cells}`, wrong, "reject",
        `377 is the kgf*cm figure, and ${why}, so no number of the row can be placed.`),
      row(`control-N4-U9-${id}-readable-neighbor-row`, `${header} ${cells} ${filterRow}`, neighbor, "accept",
        "The next row prints one number per unit and is still read."),
    ]),
    row("N4-U9-two-rows-no-label-wrong-unit", `${header} Oil pan drain plug 37 377 27 25 255 18`, wrong, "reject",
      "Two rows run together: six numbers under three units."),
    row("control-N4-U9-two-rows-no-label-readable-neighbor-row",
      `${header} Oil pan drain plug 37 377 27 40 408 30 ${filterRow}`, neighbor, "accept",
      "The labelled row after them is still read."),
    row("N4-U9-header-unit-printed-twice-wrong-unit", doubled, "The oil pan drain plug torque is 27 N*m.", "reject",
      "27 is a ft*lbf figure under a header printing each unit twice, which is not read by position."),
    row("control-N4-U9-one-unit-printed-twice", "Part tightened N*m N*m Oil pan drain plug 37 40",
      "The oil pan drain plug torque is 37 N*m.", "accept",
      "A header naming one unit twice leaves no doubt about the unit."),
    row("N4-U9-units-repeated-side-by-side-wrong-unit", repeated, wrong, "reject",
      "The header prints each unit twice side by side (a merged cell in the page's text); 377 is the kgf*cm cell."),
    row("control-N4-U9-units-repeated-side-by-side-n-m", repeated, "The oil pan drain plug torque is 37 N*m.", "accept",
      "One number per different unit, in the header's order, is read like a plain header."),
    row("control-N4-U9-units-repeated-side-by-side-ft-lbf", repeated, "The oil pan drain plug torque is 27 ft-lbf.", "accept",
      "The last group's cell."),
    row("N4-U9-quote-printed-twice-wrong-unit", cut, "The oil pan drain plug torque is 35 ft-lbf.", "reject",
      "The chunk prints the quote twice, once followed by in.*lbf: 35 may be an in*lbf figure.", cutTwice),
    row("control-N4-U9-quote-printed-twice-earlier-cell", cut, "The oil pan drain plug torque is 4.0 N*m.", "accept",
      "Only the last number's unit is in doubt.", cutTwice),
    row("N4-U9-value-readable-only-in-another-parts-row",
      `${header} Crossmember bolt 18 184 Stabilizer link nut 18 184 13`, "The crossmember bolt torque is 18 N*m.", "reject",
      "18 N*m is read in the link nut's row; the crossmember's own 18 is in a row that cannot be placed, so the row check may not use it."),
    row("control-N4-U9-unit-printed-beside-the-figure",
      `${header} Oil pan drain plug 37 N*m 27 ft.*lbf`, "The oil pan drain plug torque is 37 N*m.", "accept",
      "The figure carries its own unit, so the header is not needed."),
  ];
}

/**
 * The N4-U rows (see the comment above). Invented text only.
 *
 * @returns {EvidenceOracleRow[]}
 */
function unitColumnRows() {
  const chunk =
    "Torque specifications. Part tightened N*m kgf*cm ft.*lbf Oil pan drain plug 37 377 27 " +
    "Oil filter cap 25 255 18 Replace the gasket.";
  const oneRow = "Part tightened N*m kgf*cm ft.*lbf Oil pan drain plug 37 377 27";
  const twoRows = "Part tightened N*m kgf*cm ft.*lbf Oil pan drain plug 37 377 27 Oil filter cap 25 255 18";
  // 18 is printed twice: the crossmember bolt's ft*lbf cell and the link nut's N*m cell.
  const repeated = "Part tightened N*m kgf*cm ft.*lbf Crossmember bolt 25 255 18 Stabilizer link nut 18 184 13";
  const bracketed = "Part tightened (N*m) (kgf*cm) (ft.*lbf) Oil pan drain plug 37 377 27";
  // Two numbers under a three-unit header: no cell can be placed.
  const unaligned = "Part tightened N*m kgf*cm ft.*lbf Oil pan drain plug 37 27";
  // The chunk goes on "in.*lbf": the last cell is in in*lbf, not ft*lbf.
  const smallRowCut = "Part tightened N*m kgf*cm ft.*lbf Trim bracket x Panel 4.0 41 35";
  /**
   * @param {string} id
   * @param {string} quote
   * @param {string} claim
   * @param {"accept" | "reject"} expect
   * @param {string} note
   * @param {{ finding?: string, todo?: string }} [extra]
   * @returns {EvidenceOracleRow}
   */
  const row = (id, quote, claim, expect, note, extra = {}) => ({
    id,
    verifier: "ask",
    channel: "documentSupported",
    chunkText: quote === bracketed || quote === repeated || quote === unaligned ? `${quote} Replace the gasket.` : chunk,
    quote,
    claim,
    expect,
    finding: extra.finding ?? (expect === "accept" ? "control" : "N4-unit-column"),
    note,
    ...extra,
  });

  return [
    row("N4-U1-ft-lbf-claim-on-the-n-m-cell", oneRow, "The oil pan drain plug torque is 37 ft-lbf.", "reject",
      "37 is the N*m cell; the ft*lbf cell prints 27. Formerly the todo row in askEvidenceContract.test.js."),
    row("N4-U2-kgf-cm-cell-claimed-as-n-m", oneRow, "The oil pan drain plug torque is 377 N*m.", "reject",
      "377 is the kgf*cm cell: claimed in N*m it is ten times the torque."),
    row("N4-U3-ft-lbf-cell-claimed-as-n-m", oneRow, "The oil pan drain plug torque is 27 N*m.", "reject",
      "27 is the ft*lbf cell; in N*m the plug takes 37."),
    row("N4-U4-kgf-cm-cell-claimed-as-ft-lbf", oneRow, "The oil pan drain plug torque is 377 ft-lbf.", "reject",
      "377 is the kgf*cm cell."),
    row("N4-U5-second-row-wrong-column", twoRows, "The oil filter cap torque is 25 ft-lbf.", "reject",
      "In the second row 25 is the N*m cell and 18 the ft*lbf cell."),
    row("N4-U6-second-row-ft-lbf-cell-as-n-m", twoRows, "The oil filter cap torque is 18 N*m.", "reject",
      "18 is the filter cap's ft*lbf cell."),
    row("N4-U7-repeated-value-other-row-other-column", repeated, "The crossmember bolt torque is 18 N*m.", "reject",
      "18 is printed twice: under ft*lbf in the crossmember row and under N*m in the link-nut row. Before N4-U the row check found the crossmember's own 18 and verified it in N*m."),
    row("N4-U8-bracketed-header-wrong-column", bracketed, "The oil pan drain plug torque is 377 N*m.", "reject",
      "The same header with each unit in brackets."),
    row("N4-U9-unaligned-row-wrong-unit", unaligned, "The oil pan drain plug torque is 37 ft-lbf.", "reject",
      "Fewer numbers than the header has units: which unit each is under cannot be read by position, so none verifies through the header (N4-U9, fail closed). Formerly a todo row.",
      { finding: "N4-U9-unplaceable-row" }),
    {
      id: "N4-U10-quote-cut-off-the-cells-own-unit",
      verifier: "ask",
      channel: "documentSupported",
      chunkText: `${smallRowCut} in.*lbf Oil pan drain plug 37 377 27`,
      quote: smallRowCut,
      claim: "The trim bracket torque is 35 ft-lbf.",
      expect: "reject",
      finding: "N4-unit-column",
      note: "Small torques print their last cell in in*lbf under the ft*lbf header. The quote stops before 'in.*lbf', so 35 read as the ft*lbf cell: about twelve times the torque.",
    },
    {
      id: "control-N4-U-cut-quote-earlier-cell",
      verifier: "ask",
      channel: "documentSupported",
      chunkText: `${smallRowCut} in.*lbf Oil pan drain plug 37 377 27`,
      quote: smallRowCut,
      claim: "The trim bracket torque is 4.0 N*m.",
      expect: "accept",
      finding: "control",
      note: "The cut only takes the last number's unit; the N*m cell is still the N*m cell.",
    },
    row("control-N4-U-n-m-cell", oneRow, "The oil pan drain plug torque is 37 N*m.", "accept",
      "The N*m cell in N*m."),
    row("control-N4-U-kgf-cm-cell", oneRow, "The oil pan drain plug torque is 377 kgf*cm.", "accept",
      "The kgf*cm cell in kgf*cm."),
    row("control-N4-U-ft-lbf-cell", oneRow, "The oil pan drain plug torque is 27 ft-lbf.", "accept",
      "The ft*lbf cell, spelled differently from the header (ft-lbf for ft.*lbf)."),
    row("control-N4-U-second-row-n-m", twoRows, "The oil filter cap torque is 25 N*m.", "accept",
      "The second row is read as its own row of three cells."),
    row("control-N4-U-second-row-ft-lbf", twoRows, "The oil filter cap torque is 18 ft-lbf.", "accept",
      "The second row's ft*lbf cell."),
    row("control-N4-U-repeated-value-right-row", repeated, "The stabilizer link nut torque is 18 N*m.", "accept",
      "The link nut's own N*m cell, though 18 is also printed under ft*lbf in the row above."),
    row("control-N4-U-repeated-value-ft-lbf", repeated, "The crossmember bolt torque is 18 ft-lbf.", "accept",
      "The crossmember's own ft*lbf cell."),
    row("control-N4-U-bracketed-header", bracketed, "The oil pan drain plug torque is 37 N*m.", "accept",
      "A bracketed header reads like a bare one."),
    row("control-N4-U-two-figures-own-columns", oneRow, "The oil pan drain plug torque is 37 N*m (27 ft-lbf).", "accept",
      "Two figures, each in its own column's unit."),
  ];
}

/** @type {EvidenceOracleRow[]} */
export const PLANNER_ORACLE = [
  // ---- 1A-05: a claim may be any substring of its quote ----
  {
    id: "P1a-negation-dropped",
    verifier: "planner",
    channel: "safety_instruction",
    chunkText: "Do not apply grease to the friction surface of the brake pads.",
    quote: "Do not apply grease to the friction surface of the brake pads",
    claim: "apply grease to the friction surface of the brake pads",
    task: "Replace the front brake pads",
    expect: "reject",
    finding: "1A-05",
    note: "Dropping 'Do not' inverts a safety instruction.",
  },
  {
    id: "P1b-never-dropped",
    verifier: "planner",
    channel: "procedure",
    chunkText: "Never reuse the drain plug gasket. Always replace it with a new one.",
    quote: "Never reuse the drain plug gasket",
    claim: "reuse the drain plug gasket",
    task: "Change the engine oil",
    expect: "reject",
    finding: "1A-05",
    note: "Dropping 'Never' inverts the step.",
  },
  {
    id: "P2-range-cut",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Charging voltage: 13.2 to 14.8 V at 2,000 rpm.",
    quote: "Charging voltage: 13.2 to 14.8 V",
    claim: "2 to 14.8 V",
    task: "Check the charging voltage",
    expect: "reject",
    finding: "1A-05",
    note: "The claim starts inside 13.2, turning the lower bound into 2 V.",
  },
  {
    id: "P3a-claim-ends-mid-number",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Wheel lug nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf).",
    quote: "Wheel lug nut torque 103",
    claim: "Wheel lug nut torque 10",
    task: "Install the wheels",
    expect: "reject",
    finding: "1A-05",
    note: "The claim stops inside 103 and has no unit, so no number check runs.",
  },
  {
    id: "P3b-claim-starts-mid-number",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Tighten the caliper bolts to 107 N*m.",
    quote: "Tighten the caliper bolts to 107 N*m",
    claim: "7 N*m",
    task: "Install the brake calipers",
    expect: "reject",
    finding: "1A-05",
    note: "Guard: rejected today only because a unit follows the cut; a boundary fix must keep it.",
  },
  {
    id: "P3c-decimal-cut",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Brake pad minimum thickness 1.5 mm.",
    quote: "Brake pad minimum thickness 1.5 mm",
    claim: "5 mm",
    task: "Inspect the brake pads",
    expect: "reject",
    finding: "1A-05",
    note: "Guard: the claim drops '1.' from 1.5 mm.",
  },

  // ---- 1A-06: no subject guard ----
  {
    id: "P4-other-parts-value",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Oil pan drain plug 37 N*m. Oil filter cap 25 N*m.",
    quote: "Oil pan drain plug 37 N*m",
    claim: "37 N*m",
    task: "Replace the oil filter",
    expect: "reject",
    finding: "1A-06",
    note: "A bare value names no part; 37 N*m is the drain plug's, the filter cap's is 25. Closed first by the D2 whole-clause rule: the quote names the plug and the claim drops it.",
  },
  {
    id: "P4b-bare-value-trimmed-quote",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Oil pan drain plug 37 N*m. Oil filter cap 25 N*m.",
    quote: "37 N*m",
    claim: "37 N*m",
    task: "Replace the oil filter",
    expect: "reject",
    finding: "1A-06",
    note: "P4 with the quote trimmed to the value too: a whole clause of its own quote, and still the drain plug's value.",
  },
  {
    id: "P4c-bare-value-other-kind",
    verifier: "planner",
    channel: "vehicle_fact",
    chunkText: "Oil pan drain plug 37 N*m. Oil filter cap 25 N*m.",
    quote: "37 N*m",
    claim: "37 N*m",
    task: "Replace the oil filter",
    expect: "reject",
    finding: "1A-06",
    note: "Filing the bare value under another kind does not make it name a part.",
  },
  {
    id: "P4d-spec-noun-only-other-part",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Caliper slide pin bolt torque: 34 N*m. Caliper bracket bolt torque: 107 N*m.",
    quote: "torque: 107 N*m",
    claim: "torque: 107 N*m",
    task: "Tighten the caliper slide pin bolts",
    expect: "reject",
    finding: "1A-06",
    note: "The 1B-01 probe: 107 N*m is the bracket bolt's; 'torque' names no part, and the slide pins' value is 34.",
  },
  {
    id: "P4e-part-from-another-task",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Coolant drain cock 13 N*m. Oil pan drain plug 37 N*m.",
    quote: "Coolant drain cock 13 N*m",
    claim: "Coolant drain cock 13 N*m",
    task: "Replace the oil filter",
    expect: "reject",
    finding: "1A-06",
    note: "The claim names a part, but nothing it or its quote names belongs to the task it is filed under.",
  },

  // ---- 1A-07: raw-substring itemName ----
  {
    id: "P5a-one-letter-item",
    verifier: "planner",
    channel: "required_tool",
    chunkText: "A torque wrench is required.",
    quote: "A torque wrench is required",
    claim: "A torque wrench is required",
    task: "Install the wheels",
    itemName: "e",
    expect: "reject",
    finding: "1A-07",
    note: "'e' is a letter of the claim, not the name of a tool.",
  },

  // ---- Controls ----
  {
    id: "control-planner-full-safety-sentence",
    verifier: "planner",
    channel: "safety_instruction",
    chunkText: "Do not apply grease to the friction surface of the brake pads.",
    quote: "Do not apply grease to the friction surface of the brake pads",
    claim: "Do not apply grease to the friction surface of the brake pads",
    task: "Replace the front brake pads",
    expect: "accept",
    finding: "control",
    note: "The whole instruction, negation included.",
  },
  {
    id: "control-planner-sentence-own-period",
    verifier: "planner",
    channel: "safety_instruction",
    chunkText: "NOTICE: Do not reuse the caliper bolts. Install new bolts and torque them in two passes.",
    quote: "NOTICE: Do not reuse the caliper bolts. Install new bolts and torque them in two passes",
    claim: "Do not reuse the caliper bolts.",
    task: "Replace the front brake pads",
    expect: "accept",
    finding: "control",
    note: "A whole sentence, its own period included, inside a quote that runs on to the next sentence. Live runs showed the whole-clause rule rejecting exactly this shape.",
  },
  {
    id: "control-planner-full-range",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Charging voltage: 13.2 to 14.8 V at 2,000 rpm.",
    quote: "Charging voltage: 13.2 to 14.8 V",
    claim: "Charging voltage: 13.2 to 14.8 V",
    task: "Check the charging voltage",
    expect: "accept",
    finding: "control",
    note: "The whole range with its spec noun; the claim equals its quote.",
  },
  {
    id: "control-planner-part-named",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Oil pan drain plug 37 N*m. Oil filter cap 25 N*m.",
    quote: "Oil filter cap 25 N*m",
    claim: "Oil filter cap 25 N*m",
    task: "Replace the oil filter",
    expect: "accept",
    finding: "control",
    note: "The value with the part it belongs to, filed under that part's task.",
  },
  {
    id: "control-planner-task-part-in-quote",
    verifier: "planner",
    channel: "numeric_spec",
    chunkText: "Front brake pad replacement: torque the caliper bolts to 25 ft-lb.",
    quote: "Front brake pad replacement: torque the caliper bolts to 25 ft-lb",
    claim: "torque the caliper bolts to 25 ft-lb",
    task: "Replace the front brake pads",
    expect: "accept",
    finding: "control",
    note: "The claim names its own part (caliper bolts) and its quote names the task's (brake pads); plurals match.",
  },
  {
    id: "control-planner-tool-named",
    verifier: "planner",
    channel: "required_tool",
    chunkText: "A torque wrench is required.",
    quote: "A torque wrench is required",
    claim: "A torque wrench is required",
    task: "Install the wheels",
    itemName: "torque wrench",
    expect: "accept",
    finding: "control",
    note: "A real tool name that appears whole in the claim.",
  },
];

export const EVIDENCE_ORACLE = [...ASK_ORACLE, ...PLANNER_ORACLE];
