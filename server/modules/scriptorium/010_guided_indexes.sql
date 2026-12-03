CREATE INDEX guided_events_undo_of ON guided_events(undo_of);
CREATE INDEX guided_events_review_id ON guided_events(review_id);
CREATE INDEX guided_events_user_answered ON guided_events(user_id, answered_at, id);
