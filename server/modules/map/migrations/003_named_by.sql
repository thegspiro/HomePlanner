ALTER TABLE map_entities ADD COLUMN named_by TEXT;

-- Backfill: a mark whose name a Keeper already changed is Keeper-owned. The
-- rename trail lives in audit_log (action 'map.mapping', meta carrying the
-- changed display_name), so ownership is derived from the record, not guessed.
UPDATE map_entities
   SET named_by = (
     SELECT a.actor
       FROM audit_log a
      WHERE a.action = 'map.mapping'
        AND a.target = map_entities.entity_id
        AND json_extract(a.meta, '$.display_name') IS NOT NULL
      ORDER BY a.id DESC
      LIMIT 1
   );
