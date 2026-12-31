-- The key of a request belongs to the person who sent it, also after the meeting is given to
-- somebody else. Null with a key: booked by the version before this one, when nobody else could
-- hold the key than the organizer. That version must still be able to run, so no CHECK yet.
ALTER TABLE meetings ADD COLUMN requested_by uuid;
UPDATE meetings SET requested_by = organizer_id WHERE request_key IS NOT NULL;

ALTER TABLE meetings
  DROP CONSTRAINT meetings_request_key,
  ADD CONSTRAINT meetings_request_key UNIQUE (company_id, request_key, requested_by),
  ADD CONSTRAINT meetings_requested_by_fkey FOREIGN KEY (company_id, requested_by)
    REFERENCES users (company_id, id) ON DELETE RESTRICT;
