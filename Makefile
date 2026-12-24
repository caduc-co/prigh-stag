STAG2 ?= .compiler
DRIVER = $(STAG2)/bootstrap/node $(STAG2)/_build/stag2_build.mjs
.PHONY: all compiler agent server web terminal acp review test
.NOTPARALLEL:
all: agent server web terminal acp review

compiler:
	$(MAKE) -C $(STAG2) stag2_build
	mkdir -p dist

agent server terminal acp review: compiler
	$(DRIVER) compile --target=js -o dist/$@.mjs $@

web: compiler
	$(DRIVER) compile --target=browser -o dist/web.mjs web
	cp web/index.html web/style.css dist/

test: all
	node --test test/*.test.mjs acp/test.mjs review/test.mjs server/test.mjs agent/test.mjs
