import { createFileRoute } from "@tanstack/react-router";
import { WfmApp } from "@/components/wfm/wfm-app";

export const Route = createFileRoute("/")({ component: WfmApp });
