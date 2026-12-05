import { Suspense } from "react";
import { Loading } from "@/components/ui";
import Planner from "./view";

export const metadata = { title: "Preparedness Planner" };

export default function Page() {
  return (
    <Suspense fallback={<div className="p-8"><Loading /></div>}>
      <Planner />
    </Suspense>
  );
}
