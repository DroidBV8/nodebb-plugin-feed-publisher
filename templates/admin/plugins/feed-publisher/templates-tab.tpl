{{{ if isManager }}}
<div class="tab-pane fade" id="fp-templates" role="tabpanel">
	<div class="row g-3">
		<div class="col-12 col-lg-4">
			<div class="card">
				<div class="card-header fw-semibold d-flex flex-wrap gap-2 justify-content-between align-items-center">
					{{tx("feed-publisher:templates.list")}}
					<button class="btn btn-sm btn-primary text-nowrap" type="button" data-tpl-action="new"><i class="fa fa-plus"></i> {{tx("feed-publisher:templates.new")}}</button>
				</div>
				<div class="list-group list-group-flush" data-tpl-list></div>
				<div class="card-body border-top">
					<label class="form-label text-sm fw-semibold mb-1" for="fp-tpl-default">{{tx("feed-publisher:templates.default")}}</label>
					<div class="input-group input-group-sm">
						<select class="form-select" id="fp-tpl-default" data-tpl-default></select>
						<button class="btn btn-light" type="button" data-tpl-action="set-default">{{tx("feed-publisher:feeds.form-save")}}</button>
					</div>
					<div class="form-text">{{tx("feed-publisher:templates.default-help")}}</div>
				</div>
			</div>
			<div class="card mt-3">
				<div class="card-header fw-semibold">{{tx("feed-publisher:templates.variables")}}</div>
				<div class="card-body text-sm" data-tpl-variables></div>
			</div>
		</div>

		<div class="col-12 col-lg-8">
			<div class="card">
				<div class="card-header fw-semibold" data-tpl-title></div>
				<div class="card-body">
					<div class="alert alert-light border text-sm d-none" data-tpl-builtin>{{tx("feed-publisher:templates.builtin-note")}}</div>
					<form class="fp-tpl-form" autocomplete="off" novalidate>
						<input type="hidden" name="id" value="">
						<div class="row g-2">
							<div class="col-12 col-md-8">
								<label class="form-label text-sm fw-semibold mb-1" for="fp-tpl-name">{{tx("feed-publisher:templates.name")}}</label>
								<input class="form-control form-control-sm" id="fp-tpl-name" name="name" maxlength="60" required>
							</div>
							<div class="col-12 col-md-4">
								<label class="form-label text-sm fw-semibold mb-1" for="fp-tpl-lang">{{tx("feed-publisher:templates.lang")}}</label>
								<select class="form-select form-select-sm" id="fp-tpl-lang" name="lang">
									<option value="fr">Français</option>
									<option value="en">English</option>
								</select>
							</div>
							<div class="col-12">
								<label class="form-label text-sm fw-semibold mb-1" for="fp-tpl-titlef">{{tx("feed-publisher:templates.title-field")}}</label>
								<input class="form-control form-control-sm font-monospace" id="fp-tpl-titlef" name="title" maxlength="200" required>
							</div>
							<div class="col-12">
								<label class="form-label text-sm fw-semibold mb-1" for="fp-tpl-body">{{tx("feed-publisher:templates.body")}}</label>
								<textarea class="form-control form-control-sm font-monospace" id="fp-tpl-body" name="body" rows="7" maxlength="10000"></textarea>
							</div>
							<div class="col-12">
								<label class="form-label text-sm fw-semibold mb-1" for="fp-tpl-source">{{tx("feed-publisher:templates.source-block")}}</label>
								<textarea class="form-control form-control-sm font-monospace" id="fp-tpl-source" name="sourceBlock" rows="3" maxlength="2000"></textarea>
							</div>
						</div>
					</form>
					<div class="d-flex flex-wrap gap-2 mt-3">
						<button class="btn btn-sm btn-primary" type="button" data-tpl-action="save"><i class="fa fa-floppy-disk"></i> {{tx("feed-publisher:feeds.form-save")}}</button>
						<button class="btn btn-sm btn-light" type="button" data-tpl-action="duplicate"><i class="fa fa-copy"></i> {{tx("feed-publisher:feeds.action-duplicate")}}</button>
						<button class="btn btn-sm btn-outline-danger ms-auto" type="button" data-tpl-action="delete"><i class="fa fa-trash"></i> {{tx("feed-publisher:feeds.action-delete")}}</button>
					</div>
				</div>
			</div>

			<div class="card mt-3">
				<div class="card-header fw-semibold d-flex flex-wrap gap-2 justify-content-between align-items-center">
					{{tx("feed-publisher:templates.preview")}}
					<select class="form-select form-select-sm w-auto" data-tpl-preview-feed></select>
				</div>
				<div class="card-body">
					<div class="alert alert-warning text-sm d-none" data-tpl-unknown></div>
					<div class="text-xs text-secondary mb-2" data-tpl-content-source></div>
					<div class="fw-semibold mb-2" data-tpl-preview-title></div>
					<div class="fp-preview" data-tpl-preview></div>
				</div>
			</div>
		</div>
	</div>
</div>
{{{ end }}}
