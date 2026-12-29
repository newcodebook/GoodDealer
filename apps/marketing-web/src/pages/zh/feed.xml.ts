import type { APIRoute } from "astro";
import { buildAtomFeed } from "../feed.xml";

export const GET: APIRoute = () => buildAtomFeed("zh");
