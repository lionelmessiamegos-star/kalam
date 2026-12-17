import {
  handlePreferences,
  handleUpdatePreferences,
} from "../../../server/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handlePreferences(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleUpdatePreferences(request);
}
