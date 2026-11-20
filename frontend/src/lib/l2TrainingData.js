// TODO: BACKEND: replace with real Level 2 training videos and assessment content.

export const L2_TRAINING_VIDEOS = [
    { id: "video-1", title: "Safe coordination on scene", duration: "2 minutes" },
    { id: "video-2", title: "What you can and cannot do", duration: "2 minutes" },
    { id: "video-3", title: "Escalating to professionals", duration: "2 minutes" },
];

export const L2_TRAINING_PASS_MARK = 80;

export const L2_TRAINING_QUESTIONS = [
    {
        id: "q1",
        question: "Which of these can you do as a Level 2 responder?",
        options: [
            "Independently rescue the child",
            "Provide safe food, water, and reassurance",
            "Investigate the situation",
            "Make legal decisions",
        ],
        answerIndex: 1,
    },
    {
        id: "q2",
        question: "What must you NOT do as a Level 2 responder?",
        options: [
            "Stay nearby if it is safe",
            "Provide coordination updates",
            "Confront anyone involved",
            "Coordinate with the assigned NGO or professional",
        ],
        answerIndex: 2,
    },
    {
        id: "q3",
        question: "When professional help is required, what should you do?",
        options: [
            "Handle it yourself without telling anyone",
            "Make accusations about who is responsible",
            "Escalate when professional help is required",
            "Investigate before escalating",
        ],
        answerIndex: 2,
    },
    {
        id: "q4",
        question: "Which action is allowed if it is safe to do so?",
        options: [
            "Make legal decisions",
            "Stay nearby if it is safe",
            "Independently rescue the child",
            "Confront anyone involved",
        ],
        answerIndex: 1,
    },
    {
        id: "q5",
        question: "Which of these is something you CANNOT do?",
        options: [
            "Provide coordination updates",
            "Coordinate with the assigned NGO or professional",
            "Provide safe food, water, and reassurance",
            "Make accusations",
        ],
        answerIndex: 3,
    },
];
