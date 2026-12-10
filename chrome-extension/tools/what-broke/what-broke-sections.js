// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke since yesterday?: the list of sections, in the order the page shows them. The page, the top sentence, the
// copied summary and the CSV all work from this list and the section contract described at the top of
// what-broke-logic.js. A section is one small module with its own read; to add one, write the module and add one import
// and one entry here. The page and the other sections are not touched.
import { flowsSection } from "./what-broke-flows.js";
import { jobsSection } from "./what-broke-jobs.js";
import { loadsSection } from "./what-broke-loads.js";
import { deploysSection } from "./what-broke-deploys.js";
import { loginsSection } from "./what-broke-logins.js";
import { approvalsSection } from "./what-broke-approvals.js";
import { limitsSection } from "./what-broke-limits.js";
import { quietSection } from "./what-broke-quiet.js";

// What failed in the period first (kind "failed"), then what needs attention now (kind "attention").
export const SECTIONS = [flowsSection, jobsSection, loadsSection, deploysSection, loginsSection, approvalsSection, limitsSection, quietSection];
