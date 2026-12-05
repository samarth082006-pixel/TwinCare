import { Suspense } from "react";
import { Loading } from "@/components/ui";
import ReportView from "./report-view";

export default function Page() {
  return (
    <Suspense fallback={<Loading label="Loading report" />}>
      <ReportView />
    </Suspense>
  );
}
