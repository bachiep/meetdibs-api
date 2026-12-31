-- Every company reads the same reasons, so no company may change them. Only migrations do.
REVOKE INSERT, UPDATE ON cancel_reasons FROM meetdibs_app;
