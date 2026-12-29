-- Where people join online, if anywhere. Any https address: a company may use its own domain.
-- No column for the kind of meeting, because having a link or not already says it.
ALTER TABLE meetings ADD COLUMN meeting_url text CONSTRAINT meetings_url_check CHECK (
  meeting_url LIKE 'https://_%' AND meeting_url !~ '\s' AND char_length(meeting_url) <= 2048
);
