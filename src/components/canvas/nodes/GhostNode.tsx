"use client";

import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { isoArchetypeOf, isoTintOf } from "@/lib/iso";
import type { ComponentNodeData } from "@/store/canvasStore";
import { IsoModel } from "./IsoModel";

type GhostNode = Node<ComponentNodeData, "ghost">;

/**
 * A node an advisor quick fix would add (Spec 12, ADV-02), drawn over the canvas while the fix is
 * previewed: its archetype's isometric model, translucent, in the same fixed 160 x 120 box as a
 * component node, inside a dashed accent outline. No status and no selected ring. Not part of the
 * graph: it can't be selected, dragged or connected, and disappears when the preview ends.
 */
function GhostNodeInner({ data }: NodeProps<GhostNode>) {
  const instances = Number(data.params?.instances ?? 1);
  return (
    <div data-ghost-node={data.componentId} className="relative h-[120px] w-[160px]">
      <div aria-hidden data-ghost-outline="" className="pointer-events-none absolute inset-0" />
      <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 rounded-full bg-[var(--sf-accent)] px-1.5 text-[9px] font-semibold uppercase leading-4 tracking-wide text-[var(--sf-accent-ink)]">
        New
      </span>
      <div className="pointer-events-none absolute left-8 top-0 h-24 w-24 opacity-60">
        <IsoModel
          archetype={isoArchetypeOf(data.componentId)}
          tint={isoTintOf(data.componentId, data.category)}
          className="h-24 w-24"
        />
      </div>
      <div className="absolute left-1/2 top-[86px] flex h-[18px] max-w-[144px] -translate-x-1/2 items-center rounded-full border border-dashed border-[var(--sf-accent)] bg-[var(--sf-panel)] px-2">
        <span className="truncate whitespace-nowrap text-center text-[11px] font-medium leading-none text-[var(--sf-ink)]">
          {data.label}
        </span>
      </div>
      <span className="absolute left-1/2 top-[105px] h-[9px] -translate-x-1/2 whitespace-nowrap text-center font-mono text-[9px] leading-none text-[var(--sf-muted)]">
        {instances > 1 ? `×${instances}` : "1 instance"}
      </span>
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        style={{ top: "54%" }}
        className="!opacity-0"
      />
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        style={{ top: "54%" }}
        className="!opacity-0"
      />
    </div>
  );
}

export const GhostNode = memo(GhostNodeInner);
