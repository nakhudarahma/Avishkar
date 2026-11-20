/**
 * Mock data for Level 3 Professional and NGO experiences.
 * Kept minimal — Nirikshan's progressive-information model applies here too.
 */

export const L3_USER = {
    name: "Dr. Aparna Iyer",
    initials: "AI",
    role: "Child-Welfare Professional",
    department: "District Child Protection Unit",
    joined: "November 2024",
    city: "Thane, Maharashtra",
};

export const L3_STATS = {
    requiringAttention: 3,
    highPriority: 2,
    activeInterventions: 5,
    completed: 42,
    responseTime: "18 min",
};

export const L3_ACTIVE_CASES = [
    {
        id: "NRK-2026-1017",
        area: "Dombivli West",
        concern: "Child appears unattended",
        priority: "high",
        status: "assigned",
        source: "Level 2 · Meera",
        organization: "Nirikshan Demo Child Support",
        // TODO: BACKEND: replace mock organization contact with assigned NGO record.
        organizationContact: { name: "Nirikshan Demo Child Support", phone: "+91 90000 00101" },
        childPresent: "Yes",
        note: "L2 responder has coordinated shelter placement. Awaiting formal intake by CWC.",
        // TODO: BACKEND: replace mock responder profiles/timelines with real case participants and event history.
        l1Responder: { name: "Ravi Deshmukh", level: "Level 1", verified: true, phone: "+91 90000 00011" },
        l2Responder: { name: "Meera Kulkarni", level: "Level 2", verified: true, phone: "+91 90000 00021" },
        stepInfo: {
            l1: { by: "Ravi (L1)", at: "10:18 AM" },
            l2: { by: "Meera (L2)", at: "10:42 AM" },
            l3: { by: "Dr. Aparna Iyer (L3)", at: "11:05 AM" },
            resolved: null,
        },
        timeline: [
            { actor: "Ravi (L1)", at: "10:10 AM", text: "Arrived at location near the junction." },
            { actor: "Ravi (L1)", at: "10:18 AM", text: "Confirmed situation: child appears unattended, no guardian nearby." },
            { actor: "Ravi (L1)", at: "10:24 AM", text: "NGO alerted and assistance requested." },
            { actor: "Meera (L2)", at: "10:42 AM", text: "Arrived at location and coordinated with L1 responder." },
            { actor: "Meera (L2)", at: "10:50 AM", text: "Confirmed situation: child present, awaiting safe handover." },
            { actor: "Meera (L2)", at: "11:18 AM", text: "Situation changed: temporary shelter contact identified nearby." },
            { actor: "Meera (L2)", at: "11:30 AM", text: "Handover note: Child calm, waiting with responder for formal intake." },
            { actor: "Meera (L2)", at: "11:32 AM", text: "L2 left · 11:32 AM" },
        ],
        sensitive: {
            childProfile:
                "Approx. 6 years · appears in reasonable health · non-verbal about family. No visible injuries.",
            reporterContext: "Reporter identity redacted (privacy).",
            evidence: "1 photo (site) · geotagged approximate location only.",
        },
        flow: ["l1", "l2", "l3"],
        current: "l3",
    },
    {
        id: "NRK-2026-0996",
        area: "Bhiwandi",
        concern: "Unsafe living conditions",
        priority: "high",
        status: "intervention",
        source: "Level 2 · Meera",
        organization: "Nirikshan Demo Child Support",
        // TODO: BACKEND: replace mock organization contact with assigned NGO record.
        organizationContact: { name: "Nirikshan Demo Child Support", phone: "+91 90000 00101" },
        childPresent: "Not sure",
        note: "Coordinated with local police for a joint welfare check. Shelter placement in progress.",
        // TODO: BACKEND: replace mock responder profiles/timelines with real case participants and event history.
        l1Responder: { name: "Anaya Patil", level: "Level 1", verified: true, phone: "+91 90000 00012" },
        l2Responder: { name: "Meera Kulkarni", level: "Level 2", verified: true, phone: "+91 90000 00021" },
        l3Reviewed: true,
        l3InterventionStarted: true,
        stepInfo: {
            l1: { by: "Anaya (L1)", at: "9:05 AM" },
            l2: { by: "Meera (L2)", at: "9:40 AM" },
            l3: { by: "Dr. Aparna Iyer (L3)", at: "10:20 AM" },
            resolved: null,
        },
        timeline: [
            { actor: "Anaya (L1)", at: "8:55 AM", text: "Arrived near reported construction site." },
            { actor: "Anaya (L1)", at: "9:05 AM", text: "Confirmed situation: unsafe living conditions observed, children not clearly visible." },
            { actor: "Anaya (L1)", at: "9:12 AM", text: "NGO alerted for welfare check." },
            { actor: "Meera (L2)", at: "9:40 AM", text: "Arrived at location to support verification." },
            { actor: "Meera (L2)", at: "9:52 AM", text: "Situation changed: site activity increased, visibility limited." },
            { actor: "Meera (L2)", at: "10:05 AM", text: "Handover note: Coordinated with local contact for joint welfare check." },
            { actor: "Meera (L2)", at: "10:08 AM", text: "L2 left · 10:08 AM" },
            { actor: "Dr. Aparna Iyer (L3)", at: "10:20 AM", text: "Case reviewed." },
            { actor: "Dr. Aparna Iyer (L3)", at: "10:35 AM", text: "Intervention started." },
        ],
        sensitive: {
            childProfile:
                "Cluster of 3 children under 8 years · living beside active construction site.",
            reporterContext: "Reporter identity redacted (privacy).",
            evidence: "2 photos (site) · timeline of prior observations.",
        },
        flow: ["l1", "l2", "l3"],
        current: "l3",
    },
    {
        id: "NRK-2026-1012",
        area: "Ulhasnagar",
        concern: "Child labour concern",
        priority: "medium",
        status: "response_initiated",
        source: "Level 2 · Meera",
        organization: "Nirikshan Demo Child Support",
        // TODO: BACKEND: replace mock organization contact with assigned NGO record.
        organizationContact: { name: "Nirikshan Demo Child Support", phone: "+91 90000 00101" },
        childPresent: "Yes",
        note: "Awaiting authorized professional assignment for on-site verification.",
        // TODO: BACKEND: replace mock responder profiles/timelines with real case participants and event history.
        l1Responder: { name: "Imran Shaikh", level: "Level 1", verified: true, phone: "+91 90000 00013" },
        l2Responder: { name: "Meera Kulkarni", level: "Level 2", verified: true, phone: "+91 90000 00021" },
        stepInfo: {
            l1: { by: "Imran (L1)", at: "8:20 AM" },
            l2: { by: "Meera (L2)", at: "8:55 AM" },
            l3: { by: "Dr. Aparna Iyer (L3)", at: null },
            resolved: null,
        },
        timeline: [
            { actor: "Imran (L1)", at: "8:12 AM", text: "Arrived near workshop premises." },
            { actor: "Imran (L1)", at: "8:20 AM", text: "Confirmed situation: child seen working near workshop area." },
            { actor: "Imran (L1)", at: "8:28 AM", text: "NGO alerted for verification support." },
            { actor: "Meera (L2)", at: "8:55 AM", text: "Arrived and began coordination with local contact." },
            { actor: "Meera (L2)", at: "9:10 AM", text: "Situation changed: child moved between shops, observation ongoing." },
            { actor: "Meera (L2)", at: "9:25 AM", text: "Handover note: Requesting professional verification for on-site assessment." },
            { actor: "Meera (L2)", at: "9:28 AM", text: "L2 left · 9:28 AM" },
        ],
        sensitive: {
            childProfile: "Approx. 12 years · working near workshop premises.",
            reporterContext: "Reporter identity redacted (privacy).",
            evidence: "Observation notes only.",
        },
        flow: ["l1", "l2"],
        current: "l2",
    },
    {
        id: "NRK-2026-1045",
        area: "Kalyan West, Khadakpada",
        concern: "Child appears lost near market",
        priority: "medium",
        status: "assigned",
        source: "Level 2 · Meera",
        organization: "Nirikshan Demo Child Support",
        // TODO: BACKEND: replace mock organization contact with assigned NGO record.
        organizationContact: { name: "Nirikshan Demo Child Support", phone: "+91 90000 00102" },
        childPresent: "Yes",
        note: "Escalated for professional follow-up and family tracing support.",
        // TODO: BACKEND: replace mock responder profiles/timelines with real case participants and event history.
        l1Responder: { name: "Sara Khan", level: "Level 1", verified: true, phone: "+91 90000 00014" },
        l2Responder: { name: "Meera Kulkarni", level: "Level 2", verified: true, phone: "+91 90000 00021" },
        stepInfo: {
            l1: { by: "Sara (L1)", at: "1:12 PM" },
            l2: { by: "Meera (L2)", at: "1:35 PM" },
            l3: { by: "Dr. Aparna Iyer (L3)", at: "1:50 PM" },
            resolved: null,
        },
        timeline: [
            { actor: "Sara (L1)", at: "1:05 PM", text: "Arrived at market area after report." },
            { actor: "Sara (L1)", at: "1:12 PM", text: "Confirmed situation: child appears lost and unable to locate guardian." },
            { actor: "Sara (L1)", at: "1:18 PM", text: "NGO alerted for assistance." },
            { actor: "Meera (L2)", at: "1:35 PM", text: "Arrived and stayed with child near safe spot." },
            { actor: "Meera (L2)", at: "1:42 PM", text: "Handover note: Child safe for now; needs professional support for tracing." },
            { actor: "Meera (L2)", at: "1:44 PM", text: "L2 left · 1:44 PM" },
        ],
        sensitive: {
            childProfile: "Approx. 5 years · appears anxious but uninjured.",
            reporterContext: "Reporter identity redacted (privacy).",
            evidence: "Observation notes only.",
        },
        flow: ["l1", "l2", "l3"],
        current: "l3",
    },
    {
        id: "NRK-2026-1046",
        area: "Thane East, Kopri",
        concern: "Possible neglect concern",
        priority: "high",
        status: "intervention",
        source: "Level 2 · Meera",
        organization: "Nirikshan Demo Child Support",
        // TODO: BACKEND: replace mock organization contact with assigned NGO record.
        organizationContact: { name: "Nirikshan Demo Child Support", phone: "+91 90000 00103" },
        childPresent: "Yes",
        note: "Intervention underway with local support team.",
        // TODO: BACKEND: replace mock responder profiles/timelines with real case participants and event history.
        l1Responder: { name: "Ritika More", level: "Level 1", verified: true, phone: "+91 90000 00015" },
        l2Responder: { name: "Meera Kulkarni", level: "Level 2", verified: true, phone: "+91 90000 00021" },
        l3Reviewed: true,
        l3InterventionStarted: true,
        stepInfo: {
            l1: { by: "Ritika (L1)", at: "3:05 PM" },
            l2: { by: "Meera (L2)", at: "3:28 PM" },
            l3: { by: "Dr. Aparna Iyer (L3)", at: "3:50 PM" },
            resolved: null,
        },
        timeline: [
            { actor: "Ritika (L1)", at: "2:58 PM", text: "Arrived at reported location." },
            { actor: "Ritika (L1)", at: "3:05 PM", text: "Confirmed situation: possible neglect concern observed." },
            { actor: "Ritika (L1)", at: "3:10 PM", text: "NGO alerted." },
            { actor: "Meera (L2)", at: "3:28 PM", text: "Arrived and assessed immediate surroundings." },
            { actor: "Meera (L2)", at: "3:36 PM", text: "Situation changed: guardian contact reportedly on the way." },
            { actor: "Meera (L2)", at: "3:42 PM", text: "Handover note: Child present; recommend professional follow-up." },
            { actor: "Meera (L2)", at: "3:44 PM", text: "L2 left · 3:44 PM" },
            { actor: "Dr. Aparna Iyer (L3)", at: "3:50 PM", text: "Case reviewed." },
            { actor: "Dr. Aparna Iyer (L3)", at: "4:05 PM", text: "Intervention started." },
        ],
        sensitive: {
            childProfile: "Approx. 7 years · no visible injuries reported.",
            reporterContext: "Reporter identity redacted (privacy).",
            evidence: "Observation notes only.",
        },
        flow: ["l1", "l2", "l3"],
        current: "l3",
    },
];

export const L3_CASES = {
    assigned: [
        {
            id: "NRK-2026-1017",
            concern: "Child appears unattended",
            area: "Dombivli West",
            date: "13 Aug 2026",
            status: "assigned",
            priority: "high",
        },
        {
            id: "NRK-2026-1012",
            concern: "Child labour concern",
            area: "Ulhasnagar",
            date: "13 Aug 2026",
            status: "response_initiated",
            priority: "medium",
        },
        {
            id: "NRK-2026-1045",
            concern: "Child appears lost near market",
            area: "Kalyan West, Khadakpada",
            date: "14 Aug 2026",
            status: "assigned",
            priority: "medium",
        },
    ],
    active: [
        {
            id: "NRK-2026-0996",
            concern: "Unsafe living conditions",
            area: "Bhiwandi",
            date: "10 Aug 2026",
            status: "intervention",
            priority: "high",
        },
        {
            id: "NRK-2026-1046",
            concern: "Possible neglect concern",
            area: "Thane East, Kopri",
            date: "14 Aug 2026",
            status: "intervention",
            priority: "high",
        },
    ],
    reported: [],
    completed: [
        {
            id: "NRK-2026-0908",
            concern: "Unsafe living conditions",
            area: "Bhiwandi",
            date: "18 Jul 2026",
            status: "resolved",
            priority: "high",
        },
        {
            id: "NRK-2026-0873",
            concern: "Possible medical concern",
            area: "Thane West",
            date: "05 Jul 2026",
            status: "resolved",
            priority: "high",
        },
    ],
};

export const L3_CERTIFICATIONS = [
    { label: "Professional verification", subtle: "Dept. of Child Protection · Thane", tone: "verified" },
    { label: "Authorization status", subtle: "Active until Mar 2027", tone: "verified" },
    { label: "Training completed", subtle: "8 of 8 mandatory modules", tone: "verified" },
    { label: "Continuing education", subtle: "6 hrs due · Sep 2026", tone: "pending" },
];

/** ---------------- NGO ---------------- */

export const NGO_ORG = {
    name: "Nirikshan Demo Child Support",
    initials: "NC",
    verified: true,
    joined: "March 2024",
    areasServed: ["Thane", "Kalyan", "Dombivli", "Bhiwandi", "Ulhasnagar"],
    members: [
        { name: "Ritika Shah", email: "ritika.shah@demo.org", role: "Case Lead", verification: "Verified", active: true },
        { name: "Farhan Qureshi", email: "farhan.q@demo.org", role: "Field Coordinator", verification: "Verified", active: true },
        { name: "Deepa Rao", email: "deepa.rao@demo.org", role: "Program Head", verification: "Verified", active: true },
        { name: "Dr. Aparna Iyer", email: "aparna.iyer@demo.org", role: "Child-Welfare Professional", verification: "Verified", active: true },
        { name: "Dr. Vikram Sethi", email: "vikram.sethi@demo.org", role: "Psychologist", verification: "Pending", active: false },
    ],
    contact: "coordinator@demo.ngo (private)",
};

export const NGO_STATS = {
    newReferrals: 2,
    active: 3,
    needsAttention: 1,
    completedThisMonth: 14,
    completedAllTime: 208,
    avgResponse: "22 min",
    areasServed: 5,
};

export const NGO_REFERRALS = [
    {
        id: "REF-2418",
        caseId: "NRK-2026-1029",
        area: "Thane West",
        concern: "Child appears lost",
        priority: "medium",
        time: "8 min ago",
        source: "Level 3 · Dr. Iyer",
    },
    {
        id: "REF-2417",
        caseId: "NRK-2026-1024",
        area: "Kalyan East",
        concern: "Possible medical concern",
        priority: "high",
        time: "32 min ago",
        source: "Level 2 · Meera",
    },
];

export const NGO_ASSIGNED = [
    {
        id: "NRK-2026-1017",
        concern: "Child appears unattended",
        area: "Dombivli West",
        priority: "high",
        status: "intervention",
        responder: "Level 2 · Meera",
        stage: "intervention",
        professional: "Dr. Aparna Iyer (Level 3)",
        note: "Field team coordinating shelter placement with the district CWC.",
    },
    {
        id: "NRK-2026-0996",
        concern: "Unsafe living conditions",
        area: "Bhiwandi",
        priority: "high",
        status: "follow_up",
        responder: "Level 2 · Meera",
        stage: "follow_up",
        professional: "Dr. Aparna Iyer (Level 3)",
        note: "Placement complete. First follow-up scheduled for next week.",
    },
    {
        id: "NRK-2026-1012",
        concern: "Child labour concern",
        area: "Ulhasnagar",
        priority: "medium",
        status: "assigned",
        responder: "Level 2 · Meera",
        stage: "assigned",
        professional: null,
        note: "Awaiting field visit by NGO team.",
    },
];

export const NGO_STAGES = [
    { key: "referred", label: "Referred" },
    { key: "accepted", label: "Accepted" },
    { key: "assigned", label: "Assigned" },
    { key: "intervention", label: "Intervention" },
    { key: "follow_up", label: "Follow-up" },
    { key: "completed", label: "Completed" },
];

export const NGO_MONTHLY = [
    { month: "Mar", count: 12 },
    { month: "Apr", count: 15 },
    { month: "May", count: 18 },
    { month: "Jun", count: 16 },
    { month: "Jul", count: 20 },
    { month: "Aug", count: 14 },
];

export const NGO_AREA_MIX = [
    { area: "Thane", count: 42 },
    { area: "Kalyan", count: 55 },
    { area: "Dombivli", count: 38 },
    { area: "Bhiwandi", count: 24 },
    { area: "Ulhasnagar", count: 19 },
];

export const NGO_RECOGNITION = [
    { title: "Nirikshan Verified Partner", note: "Since Mar 2024", tone: "verified" },
    { title: "District Recognition", note: "Thane · 2025", tone: "resolved" },
    { title: "Continued Service", note: "24+ months", tone: "info" },
];
