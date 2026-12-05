import { Suspense } from "react";
import { Loading } from "@/components/ui";
import Agents from "./view";

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <Agents />
    </Suspense>
  );
}
