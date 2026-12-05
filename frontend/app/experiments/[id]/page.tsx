import { Suspense } from "react";
import { Loading } from "@/components/ui";
import ExperimentDetail from "./detail";

export default function Page() {
  return (
    <Suspense fallback={<Loading label="Loading experiment" />}>
      <ExperimentDetail />
    </Suspense>
  );
}
