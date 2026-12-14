"""NCAS generalization extensions beyond discrete Bayesian networks.

Contains:
- continuous_scm: Continuous Linear-Gaussian and Nonlinear Structural Causal Models
  (exact closed-form covariance/do-calculus/Pearl abduction-action-prediction + MC cross-check).
- smt_constraints: Symbolic QF_LIA/QF_LRA/Bool constraint solver (pure-stdlib exact solver
  with optional z3-solver backend) and formal solution verifier.
- generalization_suites: Certified base + perturbed/isomorphic benchmark builders & loaders.
- generalization_runner: Paired C0 vs B3 vs B5 (GBNF/llguidance schema-constrained) runner
  with CasualWatt energy bridge measurement and paired statistics.
"""
