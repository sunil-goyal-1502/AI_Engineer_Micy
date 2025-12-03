package com.micy.models

/**
 * Review comment from AI analysis
 * Matches VS Code extension ReviewComment interface exactly
 */
data class ReviewComment(
    val filePath: String,
    val line: Int,
    val severity: String,  // "critical", "warning", "suggestion"
    val category: String,  // "Bugs & Quality", "Security", "DRY", "Testing"
    val comment: String,
    val suggestedCode: String? = null,
    val sfiPillar: String? = null,
    val sfiPrinciple: String? = null,
    val content: String = comment  // Alias for compatibility
)

/**
 * Pull Request data from Azure DevOps
 */
data class PullRequestData(
    val id: String,
    val title: String,
    val description: String? = null,
    val author: String,
    val sourceBranch: String,
    val targetBranch: String,
    val repoId: String,
    val organization: String? = null,
    val project: String? = null,
    val files: MutableList<FileChange> = mutableListOf()
)

/**
 * File change in a PR
 */
data class FileChange(
    val path: String,
    val changeType: String,  // "add", "edit", "delete"
    var content: String? = null,
    val objectId: String? = null
)

/**
 * Bug/Work Item data from Azure DevOps
 */
data class BugData(
    val id: String,
    val title: String,
    val description: String? = null,
    val reproSteps: String? = null,
    val severity: String,
    val priority: String,
    val state: String,
    val organization: String? = null,
    val project: String? = null
)

/**
 * Azure DevOps URL parse result
 */
data class AdoUrlInfo(
    val organization: String,
    val project: String,
    val repositoryId: String? = null,
    val pullRequestId: Int? = null,
    val workItemId: Int? = null
)
