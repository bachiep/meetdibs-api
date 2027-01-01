-- Nothing sent emails before this version, so what waits here is old news: changes to meetings that
-- people have long seen in the app. Without this they would all be sent at the first start.
UPDATE notifications SET status = 'CANCELLED' WHERE status = 'PENDING';
