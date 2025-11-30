import * as vscode from 'vscode';
import { PythonBridge, TodoItem } from '../bridge/pythonBridge';

interface TodoTreeItem extends vscode.TreeItem {
    todoItem?: TodoItem;
}

export class TodoTreeProvider implements vscode.TreeDataProvider<TodoTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<TodoTreeItem | undefined | null | void> = new vscode.EventEmitter<TodoTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<TodoTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private todos: TodoItem[] = [];

    constructor(private pythonBridge: PythonBridge) {}

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    updateTodos(todos: TodoItem[]): void {
        this.todos = todos;
        this._onDidChangeTreeData.fire();
    }

    addTodo(todo: TodoItem): void {
        this.todos.push(todo);
        this._onDidChangeTreeData.fire();
    }

    updateTodoStatus(todoId: string, status: TodoItem['status']): void {
        const todo = this.todos.find(t => t.id === todoId);
        if (todo) {
            todo.status = status;
        }
        this._onDidChangeTreeData.fire();
    }

    clearTodos(): void {
        this.todos = [];
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: TodoTreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: TodoTreeItem): Thenable<TodoTreeItem[]> {
        if (element) {
            return Promise.resolve([]);
        }

        if (this.todos.length === 0) {
            const emptyItem: TodoTreeItem = {
                label: 'No tasks yet',
                description: 'Use @micy commands to create tasks',
                iconPath: new vscode.ThemeIcon('info'),
                collapsibleState: vscode.TreeItemCollapsibleState.None
            };
            return Promise.resolve([emptyItem]);
        }

        return Promise.resolve(
            this.todos.map(todo => {
                const item: TodoTreeItem = {
                    todoItem: todo,
                    label: todo.title,
                    description: `[${todo.agent}] ${todo.status}`,
                    tooltip: todo.description,
                    iconPath: this.getStatusIcon(todo.status),
                    collapsibleState: vscode.TreeItemCollapsibleState.None,
                    contextValue: 'todoItem'
                };
                return item;
            })
        );
    }

    private getStatusIcon(status: TodoItem['status']): vscode.ThemeIcon {
        switch (status) {
            case 'in-progress':
                return new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.yellow'));
            case 'completed':
                return new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('charts.green'));
            case 'failed':
                return new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red'));
            case 'pending':
            default:
                return new vscode.ThemeIcon('circle-outline');
        }
    }
}
