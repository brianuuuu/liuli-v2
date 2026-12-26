import { Space, Tag, Tooltip, message } from "antd";
import { apiErrorDetail } from "../../api/client";
import type { TagKind, TagOwner } from "../../types/api";
import { tagLabels } from "./tagBindings";

const colors = { stock: "blue", track: "purple", hotword: "orange" };

export function TagIdentities({ types, compact = false }: { types?: TagKind[]; compact?: boolean }) {
  if (compact) {
    return types?.length ? (
      <span className="tag-identities-plain">
        {types.map((kind) => (
          <span key={kind} className="tag-identity-plain-item">
            <i className={`tag-identity-dot is-${kind}`} aria-hidden="true" />
            <span>{tagLabels[kind]}</span>
          </span>
        ))}
      </span>
    ) : (
      <span className="track-cell-empty">—</span>
    );
  }
  return types?.length ? <Space size={0} wrap>
    {types.map((kind) => <Tag key={kind} color={colors[kind]}>{tagLabels[kind]}</Tag>)}
  </Space> : <span>无归属</span>;
}

export function TagIdentityDots({ types }: { types?: TagKind[] }) {
  if (!types?.length) return null;
  return (
    <span className="tag-identity-dots" aria-hidden="true">
      {types.map((kind) => <i key={kind} className={`tag-identity-dot is-${kind}`} />)}
    </span>
  );
}

function ownerUrl(owner: TagOwner) {
  if (owner.kind === "stock") return "/stock-analysis/stocks/" + owner.id;
  if (owner.kind === "track") return "/track-discovery/tracks/" + owner.id;
  return "/market-radar?hotword=" + owner.id + "&name=" + encodeURIComponent(owner.name);
}

export function TagOwners({ owners, showKind = false }: { owners?: TagOwner[]; showKind?: boolean }) {
  if (!owners?.length) return <span className="tag-owners-empty">无归属</span>;
  return (
    <span className="tag-owners">
      {owners.map((owner) => (
        <Tooltip key={`${owner.kind}:${owner.id}`} title={showKind ? undefined : `${tagLabels[owner.kind]} · ${owner.name}`} mouseEnterDelay={0.12}>
          <a className="tag-owner-pill" target="_blank" rel="noreferrer" href={ownerUrl(owner)}>
            <i className={`tag-identity-dot is-${owner.kind}`} aria-hidden="true" />
            <span>{showKind ? `${tagLabels[owner.kind]} · ${owner.name}` : owner.name}</span>
          </a>
        </Tooltip>
      ))}
    </span>
  );
}

export function showTagError(error: unknown) {
  if ((error as { errorFields?: unknown })?.errorFields) return;
  const owner = (error as { response?: { data?: { detail?: { owner?: TagOwner } } } })?.response?.data?.detail?.owner;
  message.error({
    content: <Space>{apiErrorDetail(error)}{owner && <TagOwners owners={[owner]} showKind />}</Space>,
    duration: owner ? 8 : 3
  });
}
