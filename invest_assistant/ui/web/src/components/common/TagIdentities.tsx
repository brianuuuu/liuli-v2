import { Space, Tag, message } from "antd";
import { apiErrorDetail } from "../../api/client";
import type { TagKind, TagOwner } from "../../types/api";
import { tagLabels } from "./tagBindings";

const colors = { stock: "blue", track: "purple", hotword: "orange" };

export function TagIdentities({ types }: { types?: TagKind[] }) {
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

export function TagOwners({ owners }: { owners?: TagOwner[] }) {
  if (!owners?.length) return <span>无归属</span>;
  return <Space wrap>
    {owners.map((owner) => (
      <a key={owner.kind} target="_blank" rel="noreferrer" href={ownerUrl(owner)}>
        {tagLabels[owner.kind]} · {owner.name}
      </a>
    ))}
  </Space>;
}

export function showTagError(error: unknown) {
  if ((error as { errorFields?: unknown })?.errorFields) return;
  const owner = (error as { response?: { data?: { detail?: { owner?: TagOwner } } } })?.response?.data?.detail?.owner;
  message.error({
    content: <Space>{apiErrorDetail(error)}{owner && <TagOwners owners={[owner]} />}</Space>,
    duration: owner ? 8 : 3
  });
}
