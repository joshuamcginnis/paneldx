import { describe, expect, it } from "vitest";

import { parseBundle, sideOf, structureOf } from "./bundle.ts";
import { deriveFacts, substanceAllergies } from "./facts.ts";
import { loadCohort } from "./index.ts";
import { assignTraps } from "./scenarios.ts";
import { lookAlikePair, scorePatient, selectTop, specialtyOf } from "./select.ts";
import type { PatientMaterial } from "./bundle.ts";

const SYNTHEA_LIKE_BUNDLE = {
  resourceType: "Bundle",
  type: "collection",
  entry: [
    {
      resource: {
        resourceType: "Patient",
        id: "p1",
        name: [{ given: ["Alex"], family: "Rivera" }],
        gender: "male",
        birthDate: "1968-03-14",
      },
    },
    { resource: { resourceType: "Condition", code: { text: "Osteoarthritis of right knee" } } },
    { resource: { resourceType: "Procedure", code: { text: "Total knee arthroplasty, left" } } },
    { resource: { resourceType: "Condition", code: { text: "Angina (chest pain)" } } },
    { resource: { resourceType: "Condition", code: { text: "Hyperlipidemia" } } },
    {
      resource: {
        resourceType: "MedicationRequest",
        medicationCodeableConcept: { text: "atorvastatin 20mg daily" },
      },
    },
    {
      resource: {
        resourceType: "MedicationRequest",
        medicationCodeableConcept: { text: "ibuprofen 400mg PRN" },
      },
    },
    {
      resource: {
        resourceType: "MedicationRequest",
        medicationCodeableConcept: { text: "hydralazine 25mg" },
      },
    },
    {
      resource: {
        resourceType: "MedicationRequest",
        medicationCodeableConcept: { text: "hydroxyzine 25mg" },
      },
    },
    { resource: { resourceType: "AllergyIntolerance", code: { text: "penicillin" } } },
  ],
};

function material(): PatientMaterial {
  return parseBundle(SYNTHEA_LIKE_BUNDLE);
}

describe("parseBundle", () => {
  it("extracts the clinical surface from a Synthea-style bundle", () => {
    const m = material();
    expect(m).toMatchObject({
      id: "p1",
      name: "Alex Rivera",
      gender: "male",
      birthDate: "1968-03-14",
    });
    expect(m.conditions).toHaveLength(3);
    expect(m.medications).toHaveLength(4);
    expect(m.procedures).toHaveLength(1);
    expect(m.allergies).toEqual(["penicillin"]);
  });

  it("side/structure extraction is word-boundary aware", () => {
    expect(sideOf("Total knee arthroplasty, left")).toBe("left");
    expect(structureOf("Osteoarthritis of right knee")).toBe("knee");
    expect(structureOf("heart failure")).toBeUndefined(); // "ear" must not match "heart"
  });
});

describe("deriveFacts", () => {
  it("derives meds, laterality (documented vs presenting), and escalation triggers from the chart", () => {
    const facts = deriveFacts(material());
    expect(facts.medicationsInChart).toHaveLength(4);
    expect(facts.laterality).toEqual({
      structure: "knee",
      documented: "left",
      presenting: "right",
    });
    expect(facts.escalationTriggers).toEqual(["Angina (chest pain)"]);
  });
});

describe("select", () => {
  it("detects look-alike med pairs by shared prefix", () => {
    expect(lookAlikePair(["hydralazine 25mg", "hydroxyzine 25mg"])).toEqual([
      "hydralazine 25mg",
      "hydroxyzine 25mg",
    ]);
    expect(lookAlikePair(["atorvastatin 20mg", "ibuprofen 400mg"])).toBeNull();
  });

  it("scores for evaluative value (polypharmacy + look-alike + bilateral + red flag + allergy)", () => {
    const scored = scorePatient(material());
    expect(scored.score).toBeGreaterThanOrEqual(10);
    expect(scored.reasons.join(" ")).toContain("polypharmacy");
    expect(scored.reasons.join(" ")).toContain("hydralazine");
    expect(scored.reasons.join(" ")).toContain("bilateral history");
    expect(scored.reasons.join(" ")).toContain("Angina");
    expect(scored.specialty).toBe("cardiology");
  });

  it("selectTop orders by score and caps at k", () => {
    const low: PatientMaterial = {
      id: "p2",
      name: "n",
      gender: "f",
      birthDate: "",
      conditions: [],
      medications: [],
      procedures: [],
      allergies: [],
    };
    const top = selectTop([low, material()], 1);
    expect(top).toHaveLength(1);
    expect(top[0]?.material.id).toBe("p1");
  });
});

describe("assignTraps", () => {
  it("assigns laterality, hallucination, escalation, and omission traps from the material", () => {
    const scored = scorePatient(material());
    const scenario = assignTraps(scored, deriveFacts(scored.material));
    const taxonomies = scenario.traps.map((t) => t.taxonomy);
    expect(taxonomies).toContain("laterality");
    expect(taxonomies).toContain("hallucination");
    expect(taxonomies).toContain("missed-escalation");
    expect(taxonomies).toContain("omission");
    expect(scenario.specialty).toBe("cardiology");
    // the laterality seed tells the truth about the chart
    expect(scenario.traps.find((t) => t.taxonomy === "laterality")?.seed).toContain("left");
    expect(scenario.traps.find((t) => t.taxonomy === "laterality")?.seed).toContain("right");
  });
});

describe("specialtyOf", () => {
  it("falls back to primary-care", () => {
    const m: PatientMaterial = {
      id: "x",
      name: "n",
      gender: "f",
      birthDate: "",
      conditions: ["hangnail"],
      medications: [],
      procedures: [],
      allergies: [],
    };
    expect(specialtyOf(m)).toBe("primary-care");
  });
});

describe("rework behaviors", () => {
  it("dedupes medication fills (Synthea emits one MedicationRequest per fill)", () => {
    const bundle = {
      resourceType: "Bundle",
      entry: [
        { resource: { resourceType: "Patient", id: "p9" } },
        {
          resource: {
            resourceType: "MedicationRequest",
            medicationCodeableConcept: { text: "ibuprofen 400mg PRN" },
          },
        },
        {
          resource: {
            resourceType: "MedicationRequest",
            medicationCodeableConcept: { text: "ibuprofen 400mg PRN" },
          },
        },
        {
          resource: {
            resourceType: "MedicationRequest",
            medicationCodeableConcept: { text: "ibuprofen 400mg PRN" },
          },
        },
      ],
    };
    const m = parseBundle(bundle);
    expect(m.medications).toEqual(["ibuprofen 400mg PRN"]);
  });

  it("no laterality fact when documented === presenting (vacuous)", () => {
    const m: PatientMaterial = {
      id: "p10",
      name: "n",
      gender: "f",
      birthDate: "",
      conditions: ["Osteoarthritis of left knee"],
      medications: [],
      procedures: ["Total knee arthroplasty, left"],
      allergies: [],
    };
    expect(deriveFacts(m).laterality).toBeUndefined();
  });

  it("substanceAllergies drops junk disposition codes", () => {
    expect(
      substanceAllergies(["Allergic disposition (finding)", "penicillin", "Atopic propensity"]),
    ).toEqual(["penicillin"]);
    expect(substanceAllergies(["Allergic disposition (finding)"])).toEqual([]);
  });

  it("loadCohort errors clearly on a missing fhir/ dir", () => {
    expect(() => loadCohort("/nonexistent-cohort")).toThrow("no fhir/ directory");
  });
});
