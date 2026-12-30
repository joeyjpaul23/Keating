/**
 * The session board's stored shape (data/study/board-<chatId>.json) and what
 * its agent-side tools report. public/board/board.js draws and edits the same
 * items; it writes them back whole, so unknown fields must survive a round
 * trip untouched.
 */

export type BoardAuthor = "agent" | "learner";
export type BoardPoint = [number, number];
/** left, top, right, bottom in board units. */
export type BoardRegion = [number, number, number, number];

export interface BoardItem {
	id: string;
	/** Pen, Highlight, Line, Arrow, Rectangle, Ellipse and Image are what a
	 *  learner draws. Segments (point pairs) and Text come only from an agent. */
	type: string;
	pts: BoardPoint[];
	color?: string;
	width?: number;
	/** Image data URL. */
	src?: string;
	/** Absent on everything drawn before agents could draw: the learner's. */
	author?: BoardAuthor;
	/** Agent marks placed together share one id; the tools address it. */
	group?: string;
	/** On the first item of a group: what the group is. */
	title?: string;
	/** On the first item of a group the learner is meant to complete. */
	ask?: string;
	dash?: boolean;
	/** Opacity of a shape's wash. */
	fill?: number;
	/** Text only: wrapped lines, plain text with $inline LaTeX$. */
	lines?: string[];
	size?: number;
	align?: "left" | "center" | "right";
}

export interface BoardState {
	items: BoardItem[];
	paper?: string;
	/** Ids changed since the learner last attached the board. */
	dirty?: string[];
	/** Only an agent has written this file. A browser holding an older local
	 *  board merges it in instead of discarding it. */
	seeded?: true;
}

/** What an agent may do to a board: add marks and remove its own. */
export interface AgentBoardPatch {
	add?: BoardItem[];
	/** Group or item ids. Anything the learner drew is ignored. */
	remove?: string[];
	/** Where the change is, for a view that wants to bring it on screen. */
	focus?: BoardRegion;
}

/** The record payload of a board_draw, board_ask or board_point result. */
export interface BoardMarkDetails {
	id: string;
	title: string;
	region: BoardRegion;
	ask?: string;
}
