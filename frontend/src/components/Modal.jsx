import { createPortal } from "react-dom";

export default function Modal({ open, children }) {
    if (!open || typeof document === "undefined") return null;
    return createPortal(children, document.body);
}
