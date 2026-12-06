import { Suspense } from "react";
import { Loading } from "@/components/ui";
import Mission from "./view";

export const metadata = { title: "Emergency Drill" };

export default function Page() {
  return (
    <Suspense fallback={<div className="p-8"><Loading /></div>}>
      <Mission />
    </Suspense>
  );
}
