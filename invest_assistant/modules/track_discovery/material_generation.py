from collections import defaultdict
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from invest_assistant.modules.market_radar.models import SourceTag, Tag, TrackTagRelation
from invest_assistant.modules.track_discovery.models import Track, TrackMaterial


def load_active_track_tag_map(
    db: Session,
    tag_ids: Iterable[int] | None = None,
) -> dict[int, set[int]]:
    scoped_tag_ids = {int(tag_id) for tag_id in tag_ids} if tag_ids is not None else None
    if scoped_tag_ids is not None and not scoped_tag_ids:
        return {}
    stmt = (
        select(TrackTagRelation.tag_id, TrackTagRelation.track_id)
        .join(Tag, Tag.id == TrackTagRelation.tag_id)
        .join(Track, Track.id == TrackTagRelation.track_id)
        .where(
            Tag.status == "active",
            TrackTagRelation.status == "active",
            Track.status != "archived",
        )
    )
    if scoped_tag_ids is not None:
        stmt = stmt.where(TrackTagRelation.tag_id.in_(scoped_tag_ids))
    mapping: dict[int, set[int]] = defaultdict(set)
    for tag_id_val, track_id_val in db.execute(stmt):
        mapping[int(tag_id_val)].add(int(track_id_val))
    return dict(mapping)


def create_pending_track_materials_for_source_items(
    db: Session,
    source_item_ids: Iterable[int],
    tag_ids: Iterable[int] | None = None,
    track_tag_map: dict[int, set[int]] | None = None,
) -> int:
    item_ids = sorted({int(item_id) for item_id in source_item_ids})
    if not item_ids:
        return 0
    scoped_tag_ids = {int(tag_id) for tag_id in tag_ids} if tag_ids is not None else None
    if scoped_tag_ids is not None and not scoped_tag_ids:
        return 0

    candidate_pairs: set[tuple[int, int]] = set()
    if track_tag_map is None:
        db.flush()
        candidate_stmt = (
            select(TrackTagRelation.track_id, SourceTag.source_item_id)
            .join(Track, Track.id == TrackTagRelation.track_id)
            .join(Tag, Tag.id == TrackTagRelation.tag_id)
            .join(SourceTag, SourceTag.tag_id == TrackTagRelation.tag_id)
            .where(
                SourceTag.source_item_id.in_(item_ids),
                Tag.status == "active",
                TrackTagRelation.status == "active",
                Track.status != "archived",
            )
            .distinct()
        )
        if scoped_tag_ids is not None:
            candidate_stmt = candidate_stmt.where(SourceTag.tag_id.in_(scoped_tag_ids))
        for track_id, source_item_id in db.execute(candidate_stmt):
            candidate_pairs.add((int(track_id), int(source_item_id)))
    else:
        effective_map = (
            {tag_id: targets for tag_id, targets in track_tag_map.items() if tag_id in scoped_tag_ids}
            if scoped_tag_ids is not None
            else track_tag_map
        )
        if not effective_map:
            return 0
        db.flush()
        source_tag_stmt = select(SourceTag.source_item_id, SourceTag.tag_id).where(
            SourceTag.source_item_id.in_(item_ids),
        )
        if len(effective_map) <= 500:
            source_tag_stmt = source_tag_stmt.where(SourceTag.tag_id.in_(sorted(effective_map)))
        for source_item_id, tag_id in db.execute(source_tag_stmt):
            track_ids = effective_map.get(int(tag_id))
            if not track_ids:
                continue
            item_id_val = int(source_item_id)
            for track_id in track_ids:
                candidate_pairs.add((track_id, item_id_val))

    if not candidate_pairs:
        return 0

    candidate_track_ids = sorted({track_id for track_id, _ in candidate_pairs})
    candidate_item_ids = sorted({item_id for _, item_id in candidate_pairs})
    existing_stmt = select(TrackMaterial.track_id, TrackMaterial.material_id).where(
        TrackMaterial.material_type == "source_item",
        TrackMaterial.material_id.in_(candidate_item_ids),
    )
    if len(candidate_track_ids) <= 500:
        existing_stmt = existing_stmt.where(TrackMaterial.track_id.in_(candidate_track_ids))
    existing_pairs = {
        (int(track_id), int(material_id))
        for track_id, material_id in db.execute(existing_stmt)
    }

    inserted = 0
    for track_id, source_item_id in sorted(candidate_pairs - existing_pairs):
        db.add(
            TrackMaterial(
                track_id=track_id,
                material_type="source_item",
                material_id=source_item_id,
                status="pending",
            )
        )
        inserted += 1
    if inserted:
        db.flush()
    return inserted


def create_pending_track_materials_for_source_item(
    db: Session,
    source_item_id: int,
    tag_ids: Iterable[int] | None = None,
) -> int:
    return create_pending_track_materials_for_source_items(db, [source_item_id], tag_ids=tag_ids)
