.PHONY: install setup clean venv core _install_core _wrappers _check_python \
        verify verify-full fmt _verify_py _verify_fe _verify_build _verify_e2e _static_sync

.DEFAULT_GOAL := install

VENV_DIR ?= .venv
PIP = $(VENV_DIR)/bin/pip
CRAB_BIN = $(VENV_DIR)/bin/crab
PY = $(VENV_DIR)/bin/python

# A cluster's Python module exports PYTHONPATH, which precedes the venv's site-packages
# in sys.path, so the venv's pip would import the module's pip and fail.
unexport PYTHONPATH PYTHONHOME
WEBUI = src/crab/webui
WRAPPERS_URL ?= https://github.com/HLC-Lab/crab-wrappers.git

# --- Developer verification gates ------------------------------------------
# `make verify` after every change; `make verify-full` before finishing a task
# or whenever frontend source changed. See docs/dev/dashboard/testing.md.

verify: _verify_py _verify_fe
	@echo "[verify] all green"

_verify_py:
	$(VENV_DIR)/bin/ruff check src tests
	$(VENV_DIR)/bin/ruff format --check src tests
	$(VENV_DIR)/bin/mypy
	$(PY) -m pytest -q

_verify_fe:
	cd $(WEBUI) && npx prettier --check src tests
	cd $(WEBUI) && npx eslint src tests/unit
	cd $(WEBUI) && npm run --silent type-check
	cd $(WEBUI) && npx vitest run --silent

# CI runs the two halves below in a job of their own, next to the one that runs `make verify`.
verify-full: verify _verify_build _verify_e2e
	@echo "[verify-full] all green"

_verify_build:
	cd $(WEBUI) && npm run --silent build
	$(MAKE) _static_sync
	cd $(WEBUI) && npm run --silent gen:api
	@git diff --quiet -- $(WEBUI)/src/api/generated.ts || \
	(echo "[!] src/api/generated.ts is stale against the backend's OpenAPI schema."; \
	 echo "    Commit the regenerated file (npm run gen:api) with the backend change."; exit 1)

_verify_e2e:
	@if [ -f $(WEBUI)/playwright.config.ts ]; then \
	    cd $(WEBUI) && npx playwright test; \
	else \
	    echo "[verify-full] playwright not set up yet, skipping e2e"; \
	fi

# The built SPA in src/crab/web/static is committed and shipped in the wheel;
# it must always match the frontend source (see ADR-004).
_static_sync:
	@git diff --quiet -- src/crab/web/static || \
	(echo "[!] src/crab/web/static is out of sync with the committed build."; \
	 echo "    Commit the rebuilt assets together with the source change."; exit 1)

fmt:
	$(VENV_DIR)/bin/ruff check --fix src tests
	$(VENV_DIR)/bin/ruff format src tests
	cd $(WEBUI) && npx prettier --write src tests

# 0. The Guardrail (Fails instantly if Python is too old)
_check_python:
	@[ -x "$(PY)" ] || python3 -c 'import sys; sys.exit(1) if sys.version_info < (3, 10) else sys.exit(0)' || \
	(echo "============================================================"; \
	 echo "[!] ERROR: CRAB requires Python 3.10 or higher."; \
	 echo "    You are currently using: $$(python3 --version 2>&1)"; \
	 echo ""; \
	 echo "    Suggestion: Run \`module load python\` or activate a modern"; \
	 echo "    Python environment before running \`make\` again."; \
	 echo "============================================================"; exit 1)

# 1. The Virtual Environment Builder: an existing venv is reused, so the argcomplete lines are
# appended once. Keep $(MAKE) out of this recipe: `make -n` would run it and build a real venv.
# The activate files also clear PYTHONPATH and PYTHONHOME (a cluster Python module exports them);
# an existing venv without that marker gets the lines once.
venv: _check_python
	@m="# crab: clear PYTHONPATH (a cluster Python module sets it and breaks the venv's pip; deactivate does not restore it)"; \
	if [ -x "$(PY)" ]; then \
	    echo "[=] using the existing venv $(VENV_DIR)"; \
	    if [ -f "$(VENV_DIR)/bin/activate" ] && ! grep -q 'crab: clear PYTHONPATH' "$(VENV_DIR)/bin/activate"; then \
	        printf '%s\n%s\n' "$$m" 'unset PYTHONPATH PYTHONHOME' >> "$(VENV_DIR)/bin/activate" && \
	        echo "[=] added the PYTHONPATH reset to $(VENV_DIR)/bin/activate"; \
	    fi; \
	    if [ -f "$(VENV_DIR)/bin/activate.fish" ] && ! grep -q 'crab: clear PYTHONPATH' "$(VENV_DIR)/bin/activate.fish"; then \
	        printf '%s\n%s\n' "$$m" 'set -e PYTHONPATH PYTHONHOME' >> "$(VENV_DIR)/bin/activate.fish" && \
	        echo "[=] added the PYTHONPATH reset to $(VENV_DIR)/bin/activate.fish"; \
	    fi; \
	else \
	    python3 -m venv $(VENV_DIR) && \
	    $(PIP) install --upgrade pip && \
	    $(PIP) install argcomplete && \
	    echo 'eval "$$(register-python-argcomplete crab)"' >> $(VENV_DIR)/bin/activate && \
	    echo 'register-python-argcomplete --shell fish crab | source' >> $(VENV_DIR)/bin/activate.fish && \
	    printf '%s\n%s\n' "$$m" 'unset PYTHONPATH PYTHONHOME' >> $(VENV_DIR)/bin/activate && \
	    printf '%s\n%s\n' "$$m" 'set -e PYTHONPATH PYTHONHOME' >> $(VENV_DIR)/bin/activate.fish; \
	fi

# 2. The Traffic Cop (Checks if already installed)
install:
	@if [ -x "$(CRAB_BIN)" ]; then \
	    echo "============================================================"; \
	    echo "[!] CRAB is already installed in this directory."; \
	    echo ""; \
	    echo "To configure new benchmarks, activate your environment:"; \
	    echo "    source $(VENV_DIR)/bin/activate"; \
	    echo "    crab setup"; \
	    echo ""; \
	    echo "To completely reinstall, run \`make clean\` first."; \
	    echo "============================================================"; \
	    $(MAKE) --no-print-directory _wrappers; \
	else \
	    $(MAKE) _install_core; \
	fi

# 3. CRAB and the wrappers, without the setup wizard (scripts and installers call this)
core: venv
	$(PIP) install -e .
	@$(MAKE) --no-print-directory _wrappers
	@echo "[✔] CRAB core installed in virtual environment."

# 3b. The Actual Installation: core, then the setup wizard
_install_core: core
	@echo "Launching setup wizard to configure benchmarks..."
	$(CRAB_BIN) setup

# 4. The wrappers checkout (a separate repository, ignored by this one); skipped when CRAB_PATH_WRAPPERS is set
_wrappers:
	@if [ -d wrappers ]; then \
	    echo "[=] wrappers/ already present"; \
	elif [ -n "$$CRAB_PATH_WRAPPERS" ]; then \
	    echo "[=] wrappers come from CRAB_PATH_WRAPPERS"; \
	else \
	    echo "Cloning the wrappers into wrappers/..."; \
	    git clone '$(WRAPPERS_URL)' wrappers || { echo "could not clone the wrappers from $(WRAPPERS_URL): run \`crab update\` once you are online" >&2; exit 1; }; \
	fi

setup:
	$(CRAB_BIN) setup

clean:
	@echo "Cleaning up build artifacts..."
	rm -rf build/ dist/ *.egg-info
ifeq ($(VENV_DIR),.venv)
	rm -rf $(VENV_DIR)
else
	@echo "[=] leaving the venv $(VENV_DIR) in place"
endif
