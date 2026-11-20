import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

/**
 * ModalPortal — renders children into document.body via a React portal.
 *
 * The portal div sits at z-index 1000, above the header (z-50) and
 * bottom nav (z-50), so the overlay always covers the full viewport
 * including the top bar and sidebar.
 *
 * Usage — just wrap your existing modal markup:
 *
 *   <ModalPortal>
 *     <div style={{ position:"fixed", inset:0, zIndex:1000, ... }}>
 *       ...modal content...
 *     </div>
 *   </ModalPortal>
 */
export default function ModalPortal({ children }) {
    const elRef = useRef(null);
    if (!elRef.current) {
        elRef.current = document.createElement("div");
    }

    useEffect(() => {
        const el = elRef.current;
        document.body.appendChild(el);
        return () => {
            document.body.removeChild(el);
        };
    }, []);

    return createPortal(children, elRef.current);
}

