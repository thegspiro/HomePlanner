ALTER TABLE map_entities ADD COLUMN hero INTEGER NOT NULL DEFAULT 0;
ALTER TABLE map_entities ADD COLUMN room_x REAL;
ALTER TABLE map_entities ADD COLUMN room_y REAL;

UPDATE map_entities
   SET hero = 1
 WHERE room IS NOT NULL
   AND hidden = 0
   AND kind IN ('camera', 'media');

WITH ranked_lights AS (
  SELECT entity_id,
         ROW_NUMBER() OVER (
           PARTITION BY room
           ORDER BY CASE
             WHEN instr(lower(display_name), 'center') > 0
               OR instr(lower(display_name), 'main') > 0
               OR instr(lower(display_name), 'island') > 0
               OR instr(lower(display_name), 'pendant') > 0
               OR instr(lower(display_name), 'chandel') > 0
             THEN 0
             ELSE 1
           END,
           display_name, entity_id
         ) AS room_rank
    FROM map_entities
   WHERE room IS NOT NULL
     AND hidden = 0
     AND kind = 'light'
)
UPDATE map_entities
   SET hero = 1
 WHERE entity_id IN (
   SELECT entity_id FROM ranked_lights WHERE room_rank <= 2
 );

WITH ranked_switches AS (
  SELECT entity_id,
         ROW_NUMBER() OVER (
           PARTITION BY room
           ORDER BY display_name, entity_id
         ) AS room_rank
    FROM map_entities
   WHERE room IS NOT NULL
     AND hidden = 0
     AND kind = 'switch'
)
UPDATE map_entities
   SET hero = 1
 WHERE entity_id IN (
   SELECT entity_id FROM ranked_switches WHERE room_rank = 1
 );
