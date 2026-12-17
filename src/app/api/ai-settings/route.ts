import {
  handleAiSettings,
  handleDeleteAiSettings,
  handleSaveAiSettings,
} from "../../../server/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleAiSettings(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleSaveAiSettings(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteAiSettings(request);
}
