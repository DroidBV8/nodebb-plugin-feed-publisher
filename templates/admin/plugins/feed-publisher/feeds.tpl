<div class="tab-pane fade" id="fp-feeds" role="tabpanel">
	<!-- Toolbar -->
	<div class="d-flex flex-wrap gap-2 align-items-center justify-content-between mb-3" data-feeds-toolbar>
		<div class="d-flex flex-wrap gap-2">
			<button class="btn btn-primary btn-sm" data-feeds-action="new" type="button">
				<i class="fa fa-plus"></i> {{tx("feed-publisher:feeds.add")}}
			</button>
			<label class="btn btn-light btn-sm mb-0">
				<i class="fa fa-file-import"></i> {{tx("feed-publisher:feeds.opml-import")}}
				<input type="file" class="d-none" accept=".opml,.xml,text/xml,application/xml,text/x-opml" data-feeds-opml-file>
			</label>
			<button class="btn btn-light btn-sm" data-feeds-action="opml-export" type="button">
				<i class="fa fa-file-export"></i> {{tx("feed-publisher:feeds.opml-export")}}
			</button>
		</div>
		<span class="text-sm text-secondary" data-feeds-count></span>
	</div>

	<!-- Feed form (add / edit) -->
	<div class="mb-4 d-none" data-feeds-form-card>
		<div class="d-flex flex-wrap gap-2 justify-content-between align-items-center mb-3">
			<h5 class="fw-bold tracking-tight mb-0" data-feeds-form-title></h5>
			<div class="d-flex gap-2 ms-auto">
				<button class="btn btn-primary btn-sm" type="button" data-feeds-action="save">
					<i class="fa fa-floppy-disk"></i> {{tx("feed-publisher:feeds.form-save")}}
				</button>
				<button class="btn btn-light btn-sm" type="button" data-feeds-action="cancel">{{tx("feed-publisher:feeds.form-cancel")}}</button>
			</div>
		</div>
		<form class="fp-feed-form" autocomplete="off" novalidate>
			<input type="hidden" name="fid" value="">
			<div class="card mb-3" role="group" aria-labelledby="fp-feed-group-main" data-feed-group="main">
				<div class="card-header fw-semibold" id="fp-feed-group-main">{{tx("feed-publisher:feeds.form-main")}}</div>
				<div class="card-body">
					<div class="row g-3">
						<div class="col-12 col-md-5 fp-field" data-field="name">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-name">{{tx("feed-publisher:feeds.field.name")}}</label>
							<input class="form-control form-control-sm" id="fp-feed-name" name="name" maxlength="100" required>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.name")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.name.help")}}</div>
						</div>
						<div class="col-12 col-md-7 fp-field" data-field="url">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-url">{{tx("feed-publisher:feeds.field.url")}}</label>
							<div class="input-group input-group-sm has-validation">
								<input class="form-control" id="fp-feed-url" name="url" type="url" maxlength="2048" required placeholder="https://">
								<button class="btn btn-outline-secondary" type="button" data-feeds-action="test">
									<i class="fa fa-vial"></i> {{tx("feed-publisher:feeds.form-test")}}
								</button>
								<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.url")}}</div>
							</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.url.help")}}</div>
						</div>
						<div class="col-12">
							<div class="form-check form-switch fp-field" data-field="enabled">
								<input class="form-check-input" type="checkbox" id="fp-feed-enabled" name="enabled" checked>
								<label class="form-check-label text-sm" for="fp-feed-enabled">{{tx("feed-publisher:feeds.field.enabled")}}</label>
								<div class="form-text mt-0">{{tx("feed-publisher:feeds.field.enabled.help")}}</div>
							</div>
						</div>
					</div>
					<div class="mt-3 d-none" data-feeds-test-result></div>
				</div>
			</div>

			<div class="card mb-3" role="group" aria-labelledby="fp-feed-group-fetch" data-feed-group="fetch">
				<div class="card-header fw-semibold" id="fp-feed-group-fetch">{{tx("feed-publisher:feeds.form-fetch")}}</div>
				<div class="card-body">
					<div class="row g-3">
						<div class="col-12 col-md-4 fp-field" data-field="intervalMin">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-intervalMin">{{tx("feed-publisher:feeds.field.intervalMin")}}</label>
							<input class="form-control form-control-sm fp-input-number" id="fp-feed-intervalMin" name="intervalMin" type="number" min="5" max="10080" step="1" required>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.intervalMin")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.intervalMin.help")}}</div>
						</div>
						<div class="col-12 col-md-4 fp-field" data-field="maxEntries">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-maxEntries">{{tx("feed-publisher:feeds.field.maxEntries")}}</label>
							<input class="form-control form-control-sm fp-input-number" id="fp-feed-maxEntries" name="maxEntries" type="number" min="0" max="200" step="1" required>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.maxEntries")}}</div>
							<div class="form-text" data-help="maxEntries"></div>
						</div>
						<div class="col-12 col-md-4 fp-field" data-field="maxAgeDays">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-maxAgeDays">{{tx("feed-publisher:feeds.field.maxAgeDays")}}</label>
							<input class="form-control form-control-sm fp-input-number" id="fp-feed-maxAgeDays" name="maxAgeDays" type="number" min="0" max="365" step="1" required>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.maxAgeDays")}}</div>
							<div class="form-text" data-help="maxAgeDays"></div>
						</div>
					</div>
				</div>
			</div>

			<div class="card mb-3" role="group" aria-labelledby="fp-feed-group-publication" data-feed-group="publication">
				<div class="card-header fw-semibold" id="fp-feed-group-publication">{{tx("feed-publisher:feeds.form-publication")}}</div>
				<div class="card-body">
					<div class="row g-3">
						<div class="col-12 col-md-6 fp-field" data-field="mode">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-mode">{{tx("feed-publisher:feeds.field.mode")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-mode" name="mode">
								<option value="manual">{{tx("feed-publisher:feeds.field.mode.manual")}}</option>
								<option value="auto">{{tx("feed-publisher:feeds.field.mode.auto")}}</option>
							</select>
							<div class="form-text">{{tx("feed-publisher:feeds.field.mode.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="target">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-target">{{tx("feed-publisher:feeds.field.target")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-target" name="target">
								<option value="category">{{tx("feed-publisher:feeds.field.target.category")}}</option>
								<option value="topic">{{tx("feed-publisher:feeds.field.target.topic")}}</option>
								<option value="ask">{{tx("feed-publisher:feeds.field.target.ask")}}</option>
							</select>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.target")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.target.help")}}</div>
						</div>
						<div class="col-12 fp-field d-none" data-field="targetTid" data-for-target="topic">
							<div class="form-label text-sm fw-semibold mb-1">{{tx("feed-publisher:feeds.field.targetTid")}}</div>
							<!-- Chosen topic and search button, filled by feeds.js (topics.js); the hidden input name="targetTid" is what is sent. -->
							<div data-feed-topic></div>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.targetTid")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.targetTid.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="cid" data-for-target="category ask">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-cid">{{tx("feed-publisher:feeds.field.cid")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-cid" name="cid"></select>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.cid")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.cid.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="botUsername">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-botUsername">{{tx("feed-publisher:feeds.field.botUsername")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-botUsername" name="botUsername"></select>
							<div class="invalid-feedback" data-error-for="botUsername"></div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.botUsername.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="templateId" data-for-target="category ask">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-templateId">{{tx("feed-publisher:feeds.field.templateId")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-templateId" name="templateId"></select>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.templateId")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.templateId.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="replyTemplateId" data-for-target="topic ask">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-replyTemplateId">{{tx("feed-publisher:feeds.field.replyTemplateId")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-replyTemplateId" name="replyTemplateId"></select>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.replyTemplateId")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.replyTemplateId.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="longReply" data-for-target="topic ask">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-longReply">{{tx("feed-publisher:feeds.field.longReply")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-longReply" name="longReply">
								<option value="inherit">{{tx("feed-publisher:feeds.field.contentMode.inherit")}}</option>
								<option value="ask">{{tx("feed-publisher:settings.longReplyMode.ask")}}</option>
								<option value="excerpt">{{tx("feed-publisher:settings.longReplyMode.excerpt")}}</option>
								<option value="parts">{{tx("feed-publisher:settings.longReplyMode.parts")}}</option>
							</select>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.longReply")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.longReply.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="contentMode">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-contentMode">{{tx("feed-publisher:feeds.field.contentMode")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-contentMode" name="contentMode">
								<option value="inherit">{{tx("feed-publisher:feeds.field.contentMode.inherit")}}</option>
								<option value="auto">{{tx("feed-publisher:content-mode.auto")}}</option>
								<option value="feed">{{tx("feed-publisher:content-mode.feed")}}</option>
								<option value="excerpt">{{tx("feed-publisher:content-mode.excerpt")}}</option>
							</select>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.contentMode")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.contentMode.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="removeRules">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-removeRules">{{tx("feed-publisher:feeds.field.removeRules")}}</label>
							<textarea class="form-control form-control-sm font-monospace" id="fp-feed-removeRules" name="removeRules" rows="3" maxlength="2100" spellcheck="false"></textarea>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.removeRules")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.removeRules.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="tags" data-for-target="category ask">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-tags">{{tx("feed-publisher:feeds.field.tags")}}</label>
							<!-- Pills with suggestions, filled by feeds.js (common.tagsHtml); the hidden input name="tags" is what is sent. -->
							<div data-feed-tags></div>
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.tags")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.tags.help")}}</div>
							<div class="form-check form-switch mt-1">
								<input class="form-check-input" type="checkbox" id="fp-feed-categoriesAsTags" name="categoriesAsTags">
								<label class="form-check-label text-sm" for="fp-feed-categoriesAsTags">{{tx("feed-publisher:feeds.field.categoriesAsTags")}}</label>
							</div>
						</div>
					</div>
				</div>
			</div>

			<div class="card mb-3" role="group" aria-labelledby="fp-feed-group-images" data-feed-group="images">
				<div class="card-header fw-semibold" id="fp-feed-group-images">{{tx("feed-publisher:feeds.form-images")}}</div>
				<div class="card-body">
					<div class="row g-3">
						<div class="col-12 col-md-6 fp-field" data-field="imageMode">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-imageMode">{{tx("feed-publisher:feeds.field.imageMode")}}</label>
							<select class="form-select form-select-sm" id="fp-feed-imageMode" name="imageMode">
								<option value="inherit">{{tx("feed-publisher:feeds.field.imageMode.inherit")}}</option>
								<option value="none">{{tx("feed-publisher:feeds.field.imageMode.none")}}</option>
								<option value="remote">{{tx("feed-publisher:feeds.field.imageMode.remote")}}</option>
								<option value="hosted">{{tx("feed-publisher:feeds.field.imageMode.hosted")}}</option>
							</select>
							<div class="form-text">{{tx("feed-publisher:feeds.field.imageMode.help")}}</div>
						</div>
						<div class="col-12 col-md-6 fp-field" data-field="fallbackImage">
							<label class="form-label text-sm fw-semibold mb-1" for="fp-feed-fallbackImage">{{tx("feed-publisher:feeds.field.fallbackImage")}}</label>
							<input class="form-control form-control-sm" id="fp-feed-fallbackImage" name="fallbackImage" type="url" maxlength="2048" placeholder="https://" inputmode="url">
							<div class="invalid-feedback">{{tx("feed-publisher:feeds.field-error.fallbackImage")}}</div>
							<div class="form-text">{{tx("feed-publisher:feeds.field.fallbackImage.help")}}</div>
						</div>
					</div>
				</div>
			</div>

			<div class="d-flex gap-2 justify-content-end">
				<button class="btn btn-primary btn-sm" type="button" data-feeds-action="save">
					<i class="fa fa-floppy-disk"></i> {{tx("feed-publisher:feeds.form-save")}}
				</button>
				<button class="btn btn-light btn-sm" type="button" data-feeds-action="cancel">{{tx("feed-publisher:feeds.form-cancel")}}</button>
			</div>
		</form>
	</div>

	<!-- OPML import preview -->
	<div class="card mb-3 d-none" data-feeds-opml-card>
		<div class="card-header fw-semibold">{{tx("feed-publisher:feeds.opml-title")}}</div>
		<div class="card-body">
			<p class="text-sm mb-2" data-feeds-opml-summary></p>
			<p class="text-sm text-secondary mb-2">{{tx("feed-publisher:feeds.opml-defaults")}}</p>
			<div class="table-responsive fp-opml-list mb-3">
				<table class="table table-sm align-middle mb-0">
					<tbody data-feeds-opml-rows></tbody>
				</table>
			</div>
			<div class="d-flex gap-2 justify-content-end">
				<button class="btn btn-light btn-sm" type="button" data-feeds-action="opml-cancel">{{tx("feed-publisher:feeds.form-cancel")}}</button>
				<button class="btn btn-primary btn-sm" type="button" data-feeds-action="opml-import">
					<i class="fa fa-file-import"></i> {{tx("feed-publisher:feeds.opml-import-selected")}}
				</button>
			</div>
		</div>
	</div>

	<!-- Feed list -->
	<div class="card fp-list-card">
		<div class="table-responsive">
			<table class="table table-sm align-middle mb-0 fp-feeds-table">
				<thead>
					<tr class="text-sm">
						<th class="fp-col-handle"></th>
						<th>{{tx("feed-publisher:feeds.col-name")}}</th>
						<th class="fp-col-health text-center">{{tx("feed-publisher:feeds.col-health")}}</th>
						<th class="fp-col-fetch">{{tx("feed-publisher:feeds.col-fetch")}}</th>
						<th class="fp-col-articles">{{tx("feed-publisher:feeds.col-articles")}}</th>
						<th class="fp-col-actions text-end">{{tx("feed-publisher:feeds.col-actions")}}</th>
					</tr>
				</thead>
				<tbody data-feeds-rows>
					<tr><td colspan="6" class="text-secondary text-sm">{{tx("feed-publisher:journal.loading")}}</td></tr>
				</tbody>
			</table>
		</div>
	</div>
</div>
