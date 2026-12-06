import assert from "node:assert/strict";
import { test } from "node:test";
import { CHILD_ENV, isChildSession } from "../src/guard.ts";

test("isChildSession is false without the marker", () => {
	assert.equal(isChildSession({}), false);
	assert.equal(isChildSession({ [CHILD_ENV]: undefined }), false);
	assert.equal(isChildSession({ [CHILD_ENV]: "0" }), false);
});

test("isChildSession accepts 1 and true", () => {
	assert.equal(isChildSession({ [CHILD_ENV]: "1" }), true);
	assert.equal(isChildSession({ [CHILD_ENV]: "true" }), true);
});
