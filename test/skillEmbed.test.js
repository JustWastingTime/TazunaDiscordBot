import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { getColor, getSkillColor, getSkillThumbnail, formatCardSkill } from "../scripts/utils.js";

const skills = JSON.parse(fs.readFileSync(new URL("../assets/skill.json", import.meta.url), "utf8"));

test("evolved skills use the pink embed bar", () => {
  assert.equal(getSkillColor("evoflow"), getColor("pink"));
  assert.equal(getSkillColor("evorecoverydebuff"), getColor("pink"));
  assert.equal(getSkillColor("flow"), getColor("yellow"));
  assert.equal(getSkillColor("goldenflow"), getColor("yellow"));
});

test("evolved skills use the evolved category icons", () => {
  assert.equal(getSkillThumbnail("evoflow"), "https://media.gametora.com/umamusume/skills/icon/20056.png");
  assert.equal(getSkillThumbnail("evofocus"), "https://media.gametora.com/umamusume/skills/icon/20066.png");
  assert.match(getSkillThumbnail("flow"), /utx_ico_skill_20051\.png$/);
  for (const skill of skills.filter((s) => s.rarity === "evo")) {
    assert.match(getSkillThumbnail(skill.category) ?? "", /media\.gametora\.com\/umamusume\/skills\/icon\/\d+6\.png$/, skill.skill_name);
  }
});

test("evolved skills fall back to the base category emote in lists", () => {
  const teio = skills.find((s) => s.skill_name === "Teio Step");
  assert.ok(teio);
  assert.doesNotMatch(formatCardSkill(teio.skill_name, skills), /^✨/);
});
