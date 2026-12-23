// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A made-up org for ?demo=1. It answers the page's own reads (stage-map-read.js), so the demo runs the real reader and rules.
//
// Planted problems, one each: "Legal Review" is in no sales process, "Pilot" is inactive but still on open opportunities,
// and "Verbal Agreement" is in Commit at 30%. Look-alikes that must not be flagged: "Cold Lead" (inactive, no open
// opportunities), "Negotiation/Review" (90%, Pipeline) and "On Hold" (open, Omitted, 10%).

export const DEMO_CASES = [
  { id: "", text: "Sample company: three things need a look." },
  { id: "no-record-types", text: "An org with no opportunity record types." },
  { id: "failed-process", text: "One sales process cannot be read." },
  { id: "many-record-types", text: "Many record types: scroll sideways." },
];

const stage = (ApiName, DefaultProbability, ForecastCategory, ForecastCategoryName, more = {}) => ({ ApiName, MasterLabel: ApiName, IsActive: true, IsClosed: false, IsWon: false, DefaultProbability, ForecastCategory, ForecastCategoryName, SortOrder: null, ...more });

const STAGES = [
  stage("Qualification", 10, "Pipeline", "Pipeline"),
  stage("Discovery_Call", 20, "Pipeline", "Pipeline", { MasterLabel: "Discovery" }),
  stage("Value Proposition", 50, "Pipeline", "Pipeline"),
  stage("Proposal/Price Quote", 65, "BestCase", "Best Case"),
  stage("Negotiation/Review", 90, "Pipeline", "Pipeline"),
  stage("Verbal Agreement", 30, "Forecast", "Commit"),
  stage("Legal Review", 75, "BestCase", "Best Case"),
  stage("On Hold", 10, "Omitted", "Omitted"),
  stage("Closed Won", 100, "Closed", "Closed", { IsClosed: true, IsWon: true }),
  stage("Closed Lost", 0, "Omitted", "Omitted", { IsClosed: true }),
].map((s, i) => ({ ...s, SortOrder: i + 1 }))
  // inactive stages have no sort order
  .concat([stage("Pilot", 40, "Pipeline", "Pipeline", { IsActive: false }), stage("Cold Lead", 5, "Pipeline", "Pipeline", { IsActive: false })]);

// Stage names are written the way Salesforce writes them in a sales process: punctuation percent-encoded.
const PROCESSES = [
  { Id: "019000000000001AAA", Name: "New Business", IsActive: true, values: ["Qualification", "Discovery_Call", "Value Proposition", "Proposal%2FPrice Quote", "Negotiation%2FReview", "Verbal Agreement", "Closed Won", "Closed Lost"] },
  { Id: "019000000000002AAA", Name: "Renewal", IsActive: true, values: ["Qualification", "Proposal%2FPrice Quote", "Negotiation%2FReview", "On Hold", "Closed Won", "Closed Lost"] },
  { Id: "019000000000003AAA", Name: "Partner Sales", IsActive: true, values: ["Discovery_Call", "Proposal%2FPrice Quote", "Closed Won", "Closed Lost"] },
  { Id: "019000000000004AAA", Name: "Services", IsActive: true, values: ["Value Proposition", "On Hold", "Closed Won", "Closed Lost"] },
];
const UNREADABLE = "Renewal";

const recordType = (n, Name, BusinessProcessId, IsActive = true) => ({ Id: `012${String(n).padStart(12, "0")}AAA`, Name, IsActive, BusinessProcessId });
const RECORD_TYPES = [
  recordType(1, "Enterprise", PROCESSES[0].Id),
  recordType(2, "Mid-Market", PROCESSES[0].Id),
  recordType(3, "Renewal", PROCESSES[1].Id),
  recordType(4, "Partner Resale", PROCESSES[2].Id, false),
];
const MANY = ["Americas", "Europe", "Asia Pacific", "Public Sector", "Education", "Health Care", "Government Renewal", "Channel Partner", "Online Store", "Upsell"]
  .map((name, i) => recordType(10 + i, name, PROCESSES[i % 3].Id));

const OPEN = [["Qualification", 42], ["Discovery_Call", 18], ["Value Proposition", 9], ["Proposal/Price Quote", 12], ["Negotiation/Review", 7], ["Verbal Agreement", 4], ["On Hold", 6], ["Pilot", 3]]
  .map(([StageName, n]) => ({ StageName, n }));

const answer = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
const rows = (records) => answer(200, { totalSize: records.length, done: true, records });
const refused = () => answer(400, [{ errorCode: "INSUFFICIENT_ACCESS", message: "Made-up refusal: the demo cannot read this sales process." }]);

/** A stand-in for `fetch` for one of DEMO_CASES. */
export function demoFetch(caseId = "") {
  const none = caseId === "no-record-types";
  return async (address) => {
    const url = new URL(address, "https://demo.invalid");
    if (url.pathname.endsWith("/services/data/")) return answer(200, [{ version: "67.0" }]);
    const soql = url.searchParams.get("q") || "";
    if (/FROM OpportunityStage/.test(soql)) return rows(STAGES);
    if (/SELECT Id, Metadata FROM BusinessProcess/.test(soql)) {
      const p = PROCESSES.find((x) => soql.includes(x.Id));
      if (caseId === "failed-process" && p?.Name === UNREADABLE) return refused();
      return rows(p ? [{ Id: p.Id, Metadata: { values: p.values.map((valueName) => ({ valueName })) } }] : []);
    }
    if (/FROM BusinessProcess/.test(soql)) return rows(none ? [] : PROCESSES.map(({ values, ...p }) => p));
    if (/FROM RecordType/.test(soql)) return rows(none ? [] : caseId === "many-record-types" ? [...RECORD_TYPES, ...MANY] : RECORD_TYPES);
    if (/FROM Opportunity /.test(soql)) return rows(OPEN);
    return answer(404, [{ errorCode: "NOT_FOUND", message: "The demo does not have this." }]);
  };
}
