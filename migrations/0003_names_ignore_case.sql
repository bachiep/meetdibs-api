-- "hoa mai" and "Hoa Mai" are one room to people, so the database must refuse the second one too.
-- The new indexes also cover exact duplicates, which makes the old constraints redundant.
ALTER TABLE rooms DROP CONSTRAINT rooms_name_key;
CREATE UNIQUE INDEX rooms_name_lower_key ON rooms (lower(name));

ALTER TABLE equipment DROP CONSTRAINT equipment_asset_code_key;
CREATE UNIQUE INDEX equipment_asset_code_lower_key ON equipment (lower(asset_code));
