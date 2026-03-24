INSERT INTO ai_config (key, value, description) VALUES
('expert_sort_by', 'hybrid',
 'Expert mode: sort publications by citations, year, or hybrid'),
('standard_sort_by', 'year',
 'Standard mode: sort publications by year, citations, or hybrid'),
('expert_citation_weight', '0.6',
 'Hybrid sort: weight for citation count (0.0 to 1.0)'),
('expert_recency_weight', '0.4',
 'Hybrid sort: weight for recency (0.0 to 1.0)')
ON CONFLICT (key) DO NOTHING;