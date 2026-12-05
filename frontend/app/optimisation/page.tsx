import { Suspense } from "react";
import { Loading } from "@/components/ui";
import Optimisation from "./view";

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <Optimisation />
    </Suspense>
  );
}
