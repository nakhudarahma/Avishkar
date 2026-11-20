export const MOCK_PROFESSIONAL = {
    name: "Nurse Kavita Rao",
    initials: "KR",
    role: "Pediatric nurse",
    organization: "Nirikshan Demo Medical Unit",
    verified: true,
    phone: "+91 00000 00000",
};

export const MOCK_LEVEL2_RESPONDER = {
    name: "Meera Kulkarni",
    initials: "MK",
    role: "Level 2 responder",
    verified: true,
    phone: "+91 11111 11111",
};

// TODO: BACKEND: replace this mock timer with a real assignment event/API poll.
export function scheduleMockAssignment(onAssigned) {
    const timer = setTimeout(() => onAssigned(MOCK_PROFESSIONAL), 5000);
    return () => clearTimeout(timer);
}

// TODO: BACKEND: replace with a Level 2 acceptance event/API poll.
export function scheduleMockLevel2Acceptance(onAccepted) {
    const timer = setTimeout(() => onAccepted(MOCK_LEVEL2_RESPONDER), 5000);
    return () => clearTimeout(timer);
}
