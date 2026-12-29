<div class="tab-pane fade" id="fp-access" role="tabpanel">
	<p class="text-sm text-secondary">{{tx("feed-publisher:access.intro")}}</p>

	<div class="card mb-3" data-access-steps>
		<div class="card-header fw-semibold">{{tx("feed-publisher:access.steps")}}</div>
		<div class="card-body text-sm">
			<ol class="mb-0 ps-3 d-flex flex-column gap-3">
				<li>
					<strong>{{tx("feed-publisher:access.step-group")}}</strong>
					<div class="text-secondary">{{tx("feed-publisher:access.step-group-help")}}</div>
					<a class="btn btn-light btn-sm mt-1" href="{config.relative_path}/admin/manage/groups"><i class="fa fa-users"></i> {{tx("feed-publisher:access.open-groups")}}</a>
				</li>
				<li>
					<strong>{{tx("feed-publisher:access.step-level")}}</strong>
					<div class="text-secondary">{{tx("feed-publisher:access.step-level-help")}}</div>
				</li>
				<li>
					<strong>{{tx("feed-publisher:access.step-url")}}</strong>
					<div class="text-secondary">{{tx("feed-publisher:access.step-url-help")}}</div>
					<code class="text-break user-select-all">{directUrl}</code>
				</li>
				<li>
					<strong>{{tx("feed-publisher:access.step-check")}}</strong>
					<div class="text-secondary">{{tx("feed-publisher:access.step-check-help")}}</div>
					<ul class="mb-1 ps-3">
						<li>{{tx("feed-publisher:privilege.publish")}}</li>
						<li>{{tx("feed-publisher:privilege.manage")}}</li>
					</ul>
					<div class="text-secondary">{{tx("feed-publisher:access.step-check-both")}}</div>
					<a class="btn btn-light btn-sm mt-1" href="{config.relative_path}/admin/manage/privileges/admin"><i class="fa fa-lock"></i> {{tx("feed-publisher:access.open-privileges")}}</a>
				</li>
			</ol>
		</div>
	</div>

	<div class="row g-3">
		<div class="col-12 col-lg-6">
			<div class="card h-100" data-access-level="publish">
				<div class="card-header fw-semibold">{{tx("feed-publisher:level.publish")}}</div>
				<div class="card-body">
					<p class="text-sm text-secondary">{{tx("feed-publisher:access.publish-help")}}</p>
					<ul class="list-group list-group-flush text-sm mb-3" data-access-groups></ul>
					<div class="input-group input-group-sm">
						<select class="form-select" aria-label="{{tx("feed-publisher:access.choose-group")}}" data-access-select></select>
						<button class="btn btn-primary" data-action="access-add" data-level="publish" type="button" disabled>{{tx("feed-publisher:access.add")}}</button>
					</div>
					<div class="text-sm text-secondary mt-3 d-none" data-access-users></div>
				</div>
			</div>
		</div>
		<div class="col-12 col-lg-6">
			<div class="card h-100" data-access-level="manage">
				<div class="card-header fw-semibold">{{tx("feed-publisher:level.manage")}}</div>
				<div class="card-body">
					<p class="text-sm text-secondary">{{tx("feed-publisher:access.manage-help")}}</p>
					<ul class="list-group list-group-flush text-sm mb-3" data-access-groups></ul>
					<div class="input-group input-group-sm">
						<select class="form-select" aria-label="{{tx("feed-publisher:access.choose-group")}}" data-access-select></select>
						<button class="btn btn-primary" data-action="access-add" data-level="manage" type="button" disabled>{{tx("feed-publisher:access.add")}}</button>
					</div>
					<div class="text-sm text-secondary mt-3 d-none" data-access-users></div>
				</div>
			</div>
		</div>
	</div>

	<p class="text-sm text-secondary mt-3 mb-0">{{tx("feed-publisher:access.notes-admin")}}</p>
</div>
