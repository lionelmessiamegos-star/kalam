import type { Metadata } from "next";
import { EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "مفيش اتصال" };

export default function OfflinePage() {
  return (
    <div className="page reading">
      <EmptyState
        title="مفيش اتصال بالإنترنت"
        action={
          <a className="btn btn-primary" href="/">
            جرّب تاني
          </a>
        }
      >
        الكتابة محتاجة اتصال. أول ما النت يرجع، كمّل من مكانك.
      </EmptyState>
    </div>
  );
}
