import type { Metadata } from "next";
import { DuplicatesView } from "@/components/library/DuplicatesView";
import "../library/library.css";

export const metadata: Metadata = {
  title: "Duplicates & Angles",
  alternates: { canonical: "/duplicates" },
};

export default function DuplicatesPage() {
  return <DuplicatesView />;
}
