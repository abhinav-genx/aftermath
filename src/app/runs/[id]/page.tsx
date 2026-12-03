"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { RunReview } from "@/components/RunReview";

export default function RunPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div>
      <Link href="/runs" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-text">
        <ArrowLeft className="h-3 w-3" /> Agent runs
      </Link>
      <PageHeader
        title="Change review"
        description={
          <span>
            Run <span className="mono text-text">{id}</span> — review each proposed patch as a red/green diff, approve individually or all safe changes, apply atomically, and roll back at any time.
          </span>
        }
      />
      <RunReview runId={id} />
    </div>
  );
}
