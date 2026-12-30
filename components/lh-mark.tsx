"use client";

import { useId } from "react";

/** Ringed planet from the orbital mark. Planet and rings take the strong
 *  line ink; the gap where the ring crosses in front is punched with the page. */
export function LhMark({ className = "" }: { className?: string }) {
	const gapId = `lh-ring-gap-${useId().replace(/:/g, "")}`;
	return (
		<svg aria-hidden="true" className={className} viewBox="0 0 256 256">
			<defs>
				<mask id={gapId} maskUnits="userSpaceOnUse" x="65" y="65" width="126" height="126">
					<rect x="65" y="65" width="126" height="126" fill="white" />
					<path
						d="M34 140c24 8 56 10 94 8 47-2 79-7 96-14l-2 23c-22 14-57 23-94 23-42 0-75-11-94-27Z"
						fill="black"
					/>
				</mask>
			</defs>
			<g transform="rotate(-27 128 128)">
				<path
					d="M22 131c0-17 47-31 106-31s106 14 106 31"
					fill="none"
					style={{ stroke: "var(--lh-line-strong)" }}
					strokeWidth="7"
					strokeLinecap="round"
				/>
				<circle cx="128" cy="128" r="63" style={{ fill: "var(--background)" }} />
				<circle
					cx="128"
					cy="128"
					r="63"
					style={{ fill: "var(--lh-line-strong)" }}
					mask={`url(#${gapId})`}
				/>
				<path
					d="M18.5 131c0 20 48.5 38 109.5 38s109.5-18 109.5-38h-7c0 13-44.5 25-102.5 25S25.5 144 25.5 131Z"
					style={{ fill: "var(--lh-line-strong)" }}
				/>
			</g>
		</svg>
	);
}
