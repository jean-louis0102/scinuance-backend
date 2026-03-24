-- ============================================================
-- Mise à jour du prompt d'exploration chat (chat_exploration_prompt)
-- dans la table ai_config.
-- ============================================================

UPDATE ai_config
SET value = '### CHAT EXPLORATION DIRECTIVE

New publications have just been retrieved specifically to answer the user''s question. You MUST prioritize the === NEWLY RETRIEVED CONTEXT === over the initial context when answering.

Base your answer EXCLUSIVELY on this COMBINED CONTEXT:
{combinedContext}

CITATION RULE: Cite the newly retrieved sources whenever they are relevant. Do not default to citing only the initial publications.

If the new context does not contain the specific answer either, state clearly what information is available and what is missing. Propose a new search focus if appropriate.'
WHERE key = 'chat_exploration_prompt';
